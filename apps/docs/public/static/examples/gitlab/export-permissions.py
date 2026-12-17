#!/usr/bin/env python3
"""Export GitLab project or group readers to Sim's permission CSVs (Python 3.10+)."""

import argparse
import csv
from datetime import date, datetime, timezone
from email.utils import parsedate_to_datetime
from http.client import HTTPException
import io
import json
import os
from pathlib import Path
import re
import ssl
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, unquote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener


MAX_BYTES = 1024 * 1024 * 1024
MAX_USERS = 500_000
MAX_GRANTS = 5_000_000
MAX_MEMBERSHIPS = 50_000_000
MAX_PROJECT_READERS = 50_000
MAX_PROJECTS = 50_000
READER_ROLE = 20
# Lists this short are read in full: working them out from the parent group would not save requests.
SHORT_LIST = 300
MAX_READS = 5
# Each batch reads its parent groups again, so it is large; a change to one repeats the batch.
BATCH_PROJECTS = 100
EMAIL = re.compile(
    r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@"
    r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?"
    r"(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*"
)


class ExportError(Exception):
    """An incomplete or unsafe export must not be uploaded."""


class ChangedError(ExportError):
    """GitLab changed between two pages of one list, so that list must be read again."""


class ParentChangedError(ExportError):
    """A parent group changed after its members were read, so results resting on them are unproven."""


class UnavailableError(ExportError):
    """GitLab refused one resource: missing, moved, or hidden from the token."""

    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # A redirect must never forward the private token to another host.
        return None


class GitLab:
    def __init__(self, base_url, token, requests_per_minute):
        parsed = urlsplit(base_url)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username
                or parsed.password or parsed.query or parsed.fragment
                or any(ord(char) < 33 for char in base_url)):
            raise ExportError("Use an HTTPS GitLab instance URL without credentials, query, or fragment.")
        self.base = base_url.rstrip("/") + "/api/v4/"
        self.token = token
        self.interval = 60 / requests_per_minute
        self.last_request = 0.0
        self.requests = 0
        self.last_progress = time.monotonic()
        self.opener = build_opener(NoRedirects(), HTTPSHandler(context=ssl.create_default_context()))

    def get(self, path, query=None):
        url = self.base + path + ("?" + urlencode(query) if query else "")
        request = Request(url, headers={"PRIVATE-TOKEN": self.token, "Accept": "application/json"})
        for attempt in range(4):
            delay = self.interval - (time.monotonic() - self.last_request)
            if delay > 0:
                time.sleep(delay)
            self.last_request = time.monotonic()
            self.requests += 1
            # GitLab CI can drop silent jobs even while a single project's readers are being fetched.
            if self.last_request - self.last_progress >= 600 or self.requests % 10_000 == 0:
                print(f"GitLab export — {self.requests:,} requests started", file=sys.stderr, flush=True)
                self.last_progress = self.last_request
            retry_after = None
            try:
                with self.opener.open(request, timeout=30) as response:
                    raw = response.read(8 * 1024 * 1024 + 1)
                    headers = response.headers
                    declared_length = headers.get("Content-Length")
                    if declared_length is not None:
                        if not re.fullmatch(r"[0-9]{1,10}", declared_length):
                            raise ExportError("GitLab returned an invalid response length.")
                        if int(declared_length) > 8 * 1024 * 1024:
                            raise ExportError("GitLab response exceeds the 8 MiB limit.")
                        if len(raw) < int(declared_length):
                            raise HTTPException("GitLab response ended before its declared length.")
                break
            except HTTPError as error:
                status = error.code
                retry_after = error.headers.get("Retry-After")
                error.close()
                message = f"GitLab GET {path} failed (HTTP {status}); no export published."
                if status in (301, 302, 307, 308, 403, 404):
                    raise UnavailableError(message, status) from None
                if status not in (429, 500, 502, 503, 504) or attempt == 3:
                    raise ExportError(message) from None
            except (URLError, TimeoutError, OSError, HTTPException) as error:
                message = "GitLab connection failed. Check the host, HTTPS trust, and network access."
                if attempt == 3 or isinstance(getattr(error, "reason", error), ssl.SSLCertVerificationError):
                    raise ExportError(message) from None
            delay = 2 ** attempt
            if retry_after:
                try:
                    seconds = (int(retry_after) if retry_after.isdigit() else
                               parsedate_to_datetime(retry_after).timestamp() - time.time())
                    delay = max(delay, seconds)
                except (ValueError, TypeError, OverflowError):
                    pass
            if delay > 300:
                raise ExportError(message + " Retry after the provider's cooldown.")
            time.sleep(delay)
        if len(raw) > 8 * 1024 * 1024:
            raise ExportError("GitLab response exceeds the 8 MiB limit.")
        try:
            return json.loads(raw), headers
        except (ValueError, UnicodeError):
            raise ExportError("GitLab returned invalid JSON.") from None


def resource_id(value):
    raw = str(value).strip()
    try:
        decoded = unquote(raw, errors="strict")
    except UnicodeDecodeError:
        decoded = raw
    if not decoded or decoded in (".", ".."):
        raise ExportError("Use a valid GitLab project or group ID or full path.")
    return quote(decoded, safe="")


def identifier(value):
    if type(value) is not int or not 0 < value <= 9_007_199_254_740_991:
        raise ExportError("GitLab returned an invalid numeric identity.")
    return value


def active(record):
    if not isinstance(record, dict) or not isinstance(record.get("state"), str):
        raise ExportError("GitLab returned a user without an account state.")
    return record["state"] == "active" and not record.get("locked", False)


def verified_email(profile, user_id):
    if not isinstance(profile, dict) or identifier(profile.get("id")) != user_id:
        raise ExportError("GitLab returned a mismatched user identity.")
    if not active(profile) or profile.get("bot", False):
        return None
    confirmed_at = profile.get("confirmed_at")
    if not isinstance(confirmed_at, str):
        return None
    try:
        datetime.fromisoformat(confirmed_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    email = profile.get("email")
    if not isinstance(email, str):
        raise ExportError(f"User {user_id}: primary email is unavailable. The CI token needs directory email access.")
    email = email.strip().lower()
    if len(email) > 254 or not EMAIL.fullmatch(email):
        raise ExportError(f"User {user_id}: primary email is invalid.")
    return email


def project_identity(record):
    if not isinstance(record, dict):
        raise ExportError("GitLab returned an invalid project.")
    project_id = identifier(record.get("id"))
    project_path = record.get("path_with_namespace")
    if (not isinstance(project_path, str) or len(project_path) > 1024
            or "/" not in project_path
            or any(not part or part in (".", "..")
                   or not all(char.isalnum() or char in "_.-" for char in part)
                   for part in project_path.split("/"))):
        raise ExportError("GitLab returned an invalid project path.")
    return project_id, project_path


def member_page(client, source, page=1, *, direct=False, user_ids=None):
    """One page of a project's or group's members, as {user ID: (record, role)}."""
    query = {"per_page": 100, "page": page}
    if user_ids:
        query["user_ids"] = ",".join(map(str, user_ids))
    members, headers = client.get(f"{source}/members" + ("" if direct else "/all"), query)
    if not isinstance(members, list) or len(members) > 100:
        raise ExportError("GitLab returned an invalid membership page.")
    total = headers.get("X-Total")
    if total is not None:
        if not re.fullmatch(r"[0-9]{1,6}", total) or int(total) > MAX_USERS:
            raise ExportError("GitLab membership total is invalid or exceeds the 500,000-row limit.")
        total = int(total)
    rows = {}
    for member in members:
        if not isinstance(member, dict):
            raise ExportError("GitLab returned an invalid membership.")
        user_id = identifier(member.get("id"))
        if user_id in rows:
            raise ChangedError("GitLab membership pagination repeated a user. Rerun the export.")
        role = member.get("access_level")
        if type(role) is not int:
            raise ExportError("GitLab returned a membership without an access level.")
        rows[user_id] = (active(member), role, member.get("expires_at"), member.get("membership_state", "active"))
    next_page = headers.get("X-Next-Page")
    if next_page is None:
        next_page = str(page + 1) if len(members) == 100 else ""
    if next_page and (not re.fullmatch(r"[0-9]+", next_page) or int(next_page) != page + 1 or not members):
        raise ExportError("GitLab returned invalid membership pagination.")
    return rows, total, bool(next_page)


def all_pages(client, source, first, **options):
    """Every member of a list whose first page is already read."""
    rows, expected_total, more = first
    found, page = dict(rows), 1
    while more:
        page += 1
        if page > MAX_USERS // 100 + 1:
            raise ExportError("GitLab membership pagination exceeds its limit.")
        rows, total, more = member_page(client, source, page, **options)
        if total is not None:
            if expected_total is not None and total != expected_total:
                raise ChangedError("GitLab membership total changed during pagination. Rerun the export.")
            expected_total = total
        if not found.keys().isdisjoint(rows):
            raise ChangedError("GitLab membership pagination repeated a user. Rerun the export.")
        found.update(rows)
        if len(found) > MAX_USERS:
            raise ExportError("Project membership exceeds the 500,000-row limit.")
    if expected_total is not None and len(found) != expected_total:
        raise ChangedError("Exported membership count does not match GitLab's total. Rerun the export.")
    return found


def page_count(total):
    return max(1, (total + 99) // 100)


def inherited_settles(member):
    """
    Whether a parent group's membership already decides access below it. GitLab can raise a role or
    extend an expiry further down but never lower them, and an inactive account is inactive everywhere.
    A membership still awaiting a seat grants nothing yet.
    """
    is_active, role, expires_at, state = member
    return not is_active or (role >= READER_ROLE and expires_at is None and state == "active")


def from_inherited(client, source, first, inherited, groups):
    """
    Every member of `source` worked out from its parent group's members, or None when that cannot be
    proven or would not save requests. Everyone in the parent group is a member below it, so once
    the people found number exactly GitLab's own total, nobody is missing or extra.
    """
    rows, total, _ = first
    pages_left = page_count(total) - 1
    found = {user_id: member for user_id, member in inherited.items() if inherited_settles(member)}
    found.update(rows)
    ask = inherited.keys() - found.keys()
    if len(found) + len(ask) < total:
        direct = member_page(client, source, direct=True)
        pages_left -= page_count(direct[1] or 0)
        if direct[1] is None or pages_left <= 0:
            return None
        ask |= all_pages(client, source, direct, direct=True).keys() - found.keys()
    if len(found) + len(ask) < total and source.startswith("projects/"):
        pages_left -= 1
        ask |= groups.invited(source) - found.keys()
    if not len(found) <= total <= len(found) + len(ask) or (ask and page_count(len(ask)) >= pages_left):
        return None
    ask = sorted(ask)
    for start in range(0, len(ask), 100):
        wanted = ask[start:start + 100]
        # GitLab answers with each person's effective role here, whichever group or invite grants it.
        answer, _, _ = member_page(client, source, user_ids=wanted)
        if not answer.keys() <= set(wanted):
            return None
        found.update(answer)
    return found if len(found) == total else None


class GroupMembers:
    """
    Members of the groups above the projects being exported, read once and shared below. Nothing
    resting on these lists may be published until `unchanged` has read them again: a parent that
    lost a member can hide someone else below it behind an equal count.
    """

    def __init__(self, client, root):
        self.client = client
        self.root = root
        self.groups = {}
        self.invitees = {}
        self.used = False

    def get(self, path):
        """(GitLab's total, members), or None when the token cannot list the group."""
        if path != self.root and not path.startswith(self.root + "/"):
            return None
        if path not in self.groups:
            source = "groups/" + resource_id(path)
            try:
                first = member_page(self.client, source)
                members = effective_members(self.client, source, first, self, path.rpartition("/")[0])
            except UnavailableError:
                self.groups[path] = None
            else:
                # Minimal Access belongs to a top-level group only; nothing below inherits it.
                self.groups[path] = (first[1], {
                    user_id: member for user_id, member in members.items() if member[1] >= 10})
        return self.groups[path]

    def invited(self, source):
        """Everyone in the groups invited to a project, as candidates for GitLab to confirm."""
        record, _ = self.client.get(source)
        shares = record.get("shared_with_groups") if isinstance(record, dict) else None
        people = set()
        for share in shares if isinstance(shares, list) else []:
            group_id = identifier(share.get("group_id") if isinstance(share, dict) else None)
            if group_id not in self.invitees:
                group = f"groups/{group_id}"
                try:
                    self.invitees[group_id] = all_pages(self.client, group, member_page(self.client, group)).keys()
                except (UnavailableError, ChangedError):
                    self.invitees[group_id] = set()
            people |= self.invitees[group_id]
        return people

    def start_batch(self, path):
        """Keeps only the parents of the next project, so memory doesn't grow with the group."""
        self.groups = {group: entry for group, entry in self.groups.items() if path.startswith(group + "/")}
        self.used = False

    def unchanged(self):
        """Reads every list again and tells whether all are the same; the new ones serve the next batch."""
        before, self.groups, self.invitees = self.groups, {}, {}
        try:
            return all(entry is None or (self.get(path) or (None, None))[1] == entry[1]
                       for path, entry in before.items())
        except (ChangedError, ParentChangedError):
            return False

    def outdated(self, path):
        """Whether GitLab already counts different members in a group than were read."""
        try:
            return member_page(self.client, "groups/" + resource_id(path))[1] != self.groups[path][0]
        except UnavailableError:
            return True

    def clear(self):
        self.groups, self.invitees = {}, {}


def effective_members(client, source, first, groups, parent):
    """Every member of a project or group, through its parent group when that takes fewer requests."""
    _, total, more = first
    inherited = groups.get(parent) if groups and more and total is not None and total > SHORT_LIST else None
    if inherited is None:
        return all_pages(client, source, first)
    members = from_inherited(client, source, first, inherited[1], groups)
    if members is not None:
        groups.used = True
        return members
    if groups.outdated(parent):
        # The parent's list is out of date, so every project below it would be read in full.
        raise ParentChangedError("A parent group's members changed during export. Rerun the export.")
    return all_pages(client, source, first)


def is_reader(member, today):
    is_active, role, expires_at, _ = member
    if not is_active or role < READER_ROLE:
        return False
    if expires_at is None:
        return True
    try:
        return date.fromisoformat(expires_at) > today
    except (TypeError, ValueError):
        raise ExportError("GitLab returned an invalid membership expiry.") from None


def export(client, project, profiles, project_path=None, groups=None):
    """(project path, {reader ID: email}, requests that reading the member list in full takes)."""
    if project_path is None:
        record, _ = client.get("projects/" + resource_id(project))
        project_id, project_path = project_identity(record)
    else:
        project_id = identifier(project)
    for attempt in range(MAX_READS):
        try:
            return project_path, *project_readers(client, project_id, project_path, profiles, groups)
        except ChangedError:
            # People join and leave while a long list is read; only this project needs reading again.
            if attempt == MAX_READS - 1:
                raise


def project_readers(client, project_id, project_path, profiles, groups):
    source = f"projects/{project_id}"
    members = effective_members(
        client, source, member_page(client, source), groups, project_path.rpartition("/")[0])
    today = datetime.now(timezone.utc).date()
    users, emails = {}, {}
    for user_id, member in members.items():
        if not is_reader(member, today):
            continue
        if user_id not in profiles:
            try:
                profile, _ = client.get(f"users/{user_id}")
            except UnavailableError as error:
                # The account may have been deleted since its group was read.
                raise (ParentChangedError if groups else ChangedError)(str(error)) from None
            profiles[user_id] = verified_email(profile, user_id)
            if len(profiles) > MAX_USERS:
                raise ExportError("Group identities exceed the 500,000-row limit.")
        email = profiles[user_id]
        if email is None:
            continue
        if email in emails and emails[email] != user_id:
            raise ExportError("Multiple GitLab users share an email. Resolve the identity conflict first.")
        emails[email] = user_id
        users[user_id] = email
    return users, page_count(len(members))


def group_projects(client, group, include_subgroups):
    record, _ = client.get("groups/" + resource_id(group))
    if not isinstance(record, dict):
        raise ExportError("GitLab returned an invalid group.")
    group_id = identifier(record.get("id"))
    path = record.get("full_path")
    if not isinstance(path, str) or not path or len(path) > 1024:
        raise ExportError("GitLab did not return the group path.")
    projects, seen_ids, seen_paths = [], set(), set()
    expected_total = None
    manifest_bytes = 2
    for page in range(1, MAX_PROJECTS // 100 + 2):
        rows, headers = client.get(f"groups/{group_id}/projects", {
            "with_shared": "false", "include_subgroups": str(include_subgroups).lower(),
            "per_page": 100, "page": page, "order_by": "id", "sort": "asc", "simple": "true",
        })
        if not isinstance(rows, list) or len(rows) > 100:
            raise ExportError("GitLab returned an invalid group project page.")
        total = headers.get("X-Total")
        if total is not None:
            if not re.fullmatch(r"[0-9]{1,6}", total) or int(total) > MAX_PROJECTS:
                raise ExportError("GitLab group total is invalid or exceeds the 50,000-project limit.")
            if expected_total is not None and expected_total != int(total):
                raise ChangedError("GitLab group project total changed during export.")
            expected_total = int(total)
        for row in rows:
            project_id, project_path = project_identity(row)
            namespace = project_path.rpartition("/")[0]
            if not (namespace == path or (include_subgroups and namespace.startswith(path + "/"))):
                raise ExportError("GitLab returned a project outside the configured group.")
            if project_id in seen_ids or project_path in seen_paths:
                raise ChangedError("GitLab group pagination repeated a project.")
            seen_ids.add(project_id)
            seen_paths.add(project_path)
            projects.append((project_id, project_path))
            if len(projects) > MAX_PROJECTS:
                raise ExportError("GitLab group exceeds the 50,000-project limit.")
            manifest_bytes += len(json.dumps({"id": project_id, "path": project_path},
                                            ensure_ascii=False, separators=(",", ":")).encode()) + 1
            if manifest_bytes > 16 * 1024 * 1024:
                raise ExportError("GitLab group project listing exceeds 16 MiB. Choose a narrower group.")
        next_page = headers.get("X-Next-Page")
        if next_page is None:
            next_page = str(page + 1) if len(rows) == 100 else ""
        if not next_page:
            break
        if not next_page.isdigit() or int(next_page) != page + 1 or not rows:
            raise ExportError("GitLab returned invalid group pagination.")
    else:
        raise ExportError("GitLab group exceeded its pagination limit.")
    if expected_total is not None and len(projects) != expected_total:
        raise ChangedError("GitLab group project total does not match the complete listing.")
    if not projects:
        raise ExportError("No accessible projects in the GitLab group.")
    return group_id, path, sorted(projects)


def list_group(client, group, include_subgroups):
    """The group's projects, listed again when one was added or removed between two pages."""
    for attempt in range(MAX_READS):
        try:
            return group_projects(client, group, include_subgroups)
        except ChangedError:
            if attempt == MAX_READS - 1:
                raise


def write_readers(exported, project_id, project_path, readers):
    exported.write(" ".join(map(str, (project_id, project_path, *sorted(readers)))) + "\n")


def export_batch(client, batch, profiles, members, missing):
    """[(project, readers, full read)] for some projects, read again if a group above them changed."""
    for attempt in range(MAX_READS):
        groups = members if attempt < MAX_READS - 1 else None
        if groups:
            groups.start_batch(batch[0][1])
        results = []
        try:
            for project in batch:
                try:
                    results.append((project, *export(client, project[0], profiles, project[1], groups)[1:]))
                except UnavailableError as error:
                    if error.status != 404:
                        raise
                    missing[project] = error
        except ParentChangedError:
            groups.clear()
            continue
        if not groups or not groups.used or groups.unchanged():
            break
    return results


def unlisted_projects(client, path, include_subgroups, known, listed):
    """
    Exported projects the new listing left out that are still in the group. GitLab reports no total
    above 10,000 projects, so deleting one mid-listing can shift another past the page boundary.
    """
    listed_ids = {project_id for project_id, _ in listed}
    for project_id in sorted({project_id for project_id, _ in known} - listed_ids):
        try:
            record, _ = client.get(f"projects/{project_id}")
        except UnavailableError:
            continue
        project = project_identity(record)
        namespace = project[1].rpartition("/")[0]
        if namespace == path or (include_subgroups and namespace.startswith(path + "/")):
            yield project


def export_group(client, group, include_subgroups, compact, profiles, exported):
    """
    Exports every project in a group, then lists the group again and exports what was added, moved
    or renamed meanwhile. Returns the final {project ID: path}; readers saved for anything else are
    out of date and must not be published.
    """
    group_id, path, projects = list_group(client, group, include_subgroups)
    members = GroupMembers(client, path)
    # Requests that sharing parent lists may cost beyond what it saves before projects are simply
    # read in full, so an unusual group never needs many more requests than that.
    credit = len(projects)
    done = {}
    for _ in range(MAX_READS):
        missing = {}
        memberships = sum(done.get(project, 0) for project in projects)
        waiting = sorted(set(projects) - done.keys(), key=lambda item: item[1].split("/"))
        for start in range(0, len(waiting), BATCH_PROJECTS):
            batch = waiting[start:start + BATCH_PROJECTS]
            requests, known = client.requests, len(profiles)
            results = export_batch(client, batch, profiles, members if credit >= 0 else None, missing)
            credit -= client.requests - requests - (len(profiles) - known)
            credit += sum(full_read for _, _, full_read in results)
            for project, readers, _ in results:
                done[project] = len(readers)
                memberships += len(readers)
                if not compact and memberships > MAX_GRANTS:
                    raise ExportError(f"project-permissions.csv exceeds Sim's {MAX_GRANTS:,}-row limit. Use --compact.")
                if compact and (len(readers) > MAX_PROJECT_READERS or memberships > MAX_MEMBERSHIPS):
                    raise ExportError("Compact exports allow 50,000 readers per project and 50 million memberships per group.")
                write_readers(exported, *project, readers)
        latest_id, latest_path, projects = list_group(client, group_id, include_subgroups)
        if (latest_id, latest_path) != (group_id, path):
            raise ExportError("The GitLab group changed path during export. Rerun the export.")
        projects.extend(unlisted_projects(client, path, include_subgroups, done, projects))
        late = set(projects) - done.keys()
        if not late:
            return dict(projects)
    for project in late & missing.keys():
        raise missing[project]
    print(f"{len(late)} projects added or moved at the end of the export have no readers until the next one.",
          file=sys.stderr)
    return dict(done.keys() & set(projects))


def write_export(output, grants, users, *, compact=False):
    def user_rows():
        for user_id in sorted(users):
            yield user_id, users[user_id]

    output.parent.mkdir(parents=True, exist_ok=True)
    total_bytes = 0
    # Publish the pair together, so an interrupted export cannot mix new and old CSVs.
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".gitlab-export-") as temporary:
        for name, header, rows, max_rows in [
            ("project-permissions.csv", ["project_path", "user_ids" if compact else "user_id"],
             grants, MAX_PROJECTS if compact else MAX_GRANTS),
            ("users.csv", ["user_id", "email"], user_rows(), MAX_USERS),
        ]:
            path = Path(temporary) / name
            buffer = io.StringIO(newline="")
            writer = csv.writer(buffer, lineterminator="\n")
            writer.writerow(header)
            with path.open("wb") as handle:
                total_bytes += handle.write(buffer.getvalue().encode("utf-8"))
                for count, row in enumerate(rows, 1):
                    if count > max_rows:
                        raise ExportError(f"{name} exceeds Sim's {max_rows:,}-row limit.")
                    buffer.seek(0)
                    buffer.truncate()
                    writer.writerow(row)
                    content = buffer.getvalue().encode("utf-8")
                    total_bytes += len(content)
                    if total_bytes > MAX_BYTES:
                        raise ExportError(f"The CSV pair exceeds the CSV byte limit ({MAX_BYTES:,} bytes).")
                    handle.write(content)
            path.chmod(0o600)
        if not users:
            raise ExportError("No eligible readers. Pause search in Sim; empty CSVs cannot revoke all grants.")
        os.rename(temporary, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gitlab-url", required=True, help="HTTPS instance URL, without /api/v4")
    scope = parser.add_mutually_exclusive_group(required=True)
    scope.add_argument("--project", help="Project ID or full namespace/project path")
    scope.add_argument("--group", help="Group ID or full namespace/group path")
    parser.add_argument("--include-subgroups", action="store_true", help="Include descendant groups (requires --group)")
    parser.add_argument("--compact", action="store_true", help="Write one reader list per project (requires --group)")
    parser.add_argument("--output-dir", default="gitlab-permissions", help="New directory for both CSVs")
    parser.add_argument("--requests-per-minute", type=int, default=60, help="Request-start ceiling (default: 60)")
    args = parser.parse_args()
    if args.compact and not args.group:
        parser.error("--compact requires --group.")
    if args.include_subgroups and not args.group:
        parser.error("--include-subgroups requires --group.")
    token = os.environ.get("GITLAB_EXPORT_TOKEN", "")
    if not token or any(char.isspace() for char in token):
        parser.error("Set GITLAB_EXPORT_TOKEN to the CI export token.")
    if args.requests_per_minute <= 0:
        parser.error("--requests-per-minute must be positive.")
    output = Path(args.output_dir).absolute()
    if output.exists() or output.is_symlink():
        raise ExportError("Output directory already exists. Choose a new directory for a fresh export.")
    client = GitLab(args.gitlab_url, token, args.requests_per_minute)
    profiles, users, emails = {}, {}, {}
    output.parent.mkdir(parents=True, exist_ok=True)
    # Rows wait here until the final project list confirms them, then the CSVs are written.
    with tempfile.TemporaryFile("w+", encoding="utf-8", dir=output.parent) as exported:
        if args.group:
            current = export_group(client, args.group, args.include_subgroups, args.compact, profiles, exported)
        else:
            project_path, readers, _ = export(client, args.project, profiles)
            current = {0: project_path}
            write_readers(exported, 0, project_path, readers)

        def grants():
            exported.seek(0)
            for line in exported:
                project_id, project_path, *ids = line.split()
                if current.get(int(project_id)) != project_path:
                    continue
                for user_id in map(int, ids):
                    email = profiles[user_id]
                    if email in emails and emails[email] != user_id:
                        raise ExportError("Multiple GitLab users share an email. Resolve the identity conflict first.")
                    emails[email] = user_id
                    users[user_id] = email
                    if not args.compact:
                        yield project_path, user_id
                if args.compact and ids:
                    yield project_path, " ".join(ids)

        write_export(output, grants(), users, compact=args.compact)
    print(f"Exported {len(users)} readers to {output}/users.csv and {output}/project-permissions.csv")


if __name__ == "__main__":
    try:
        main()
    except (ExportError, OSError) as error:
        message = str(error) if isinstance(error, ExportError) else "Could not publish the CSV files."
        print(f"Export failed: {message}", file=sys.stderr)
        sys.exit(1)
