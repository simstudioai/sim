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
EMAIL = re.compile(
    r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@"
    r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?"
    r"(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*"
)


class ExportError(Exception):
    """An incomplete or unsafe export must not be uploaded."""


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


def export(client, project, profiles, project_path=None):
    if project_path is None:
        record, _ = client.get("projects/" + resource_id(project))
        project_id, project_path = project_identity(record)
    else:
        project_id = identifier(project)
    users, emails, seen_members = {}, {}, set()
    today = datetime.now(timezone.utc).date()
    page = 1
    expected_total = None
    while page <= MAX_USERS // 100 + 1:
        members, headers = client.get(f"projects/{project_id}/members/all",
                                      {"per_page": 100, "page": page})
        if not isinstance(members, list) or len(members) > 100:
            raise ExportError("GitLab returned an invalid membership page.")
        total = headers.get("X-Total")
        if total is not None:
            if not re.fullmatch(r"[0-9]{1,6}", total) or int(total) > MAX_USERS:
                raise ExportError("GitLab membership total is invalid or exceeds the 500,000-row limit.")
            if expected_total is not None and int(total) != expected_total:
                raise ExportError("GitLab membership total changed during pagination. Rerun the export.")
            expected_total = int(total)
        for member in members:
            if not isinstance(member, dict):
                raise ExportError("GitLab returned an invalid membership.")
            user_id = identifier(member.get("id"))
            if user_id in seen_members:
                raise ExportError("GitLab membership pagination repeated a user. Rerun the export.")
            seen_members.add(user_id)
            if len(seen_members) > MAX_USERS:
                raise ExportError("Project membership exceeds the 500,000-row limit.")
            role = member.get("access_level")
            if type(role) is not int:
                raise ExportError("GitLab returned a membership without an access level.")
            if not active(member) or role < 20:
                continue
            expiry = member.get("expires_at")
            if expiry is not None:
                try:
                    expired = date.fromisoformat(expiry) <= today
                except (TypeError, ValueError):
                    raise ExportError("GitLab returned an invalid membership expiry.") from None
                if expired:
                    continue
            if user_id not in profiles:
                profile, _ = client.get(f"users/{user_id}")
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
        next_page = headers.get("X-Next-Page")
        if next_page is None:
            next_page = str(page + 1) if len(members) == 100 else ""
        if not next_page:
            break
        if not re.fullmatch(r"[0-9]+", next_page) or int(next_page) != page + 1 or not members:
            raise ExportError("GitLab returned invalid membership pagination.")
        page = int(next_page)
    else:
        raise ExportError("GitLab membership pagination exceeds its limit.")
    if expected_total is not None and len(seen_members) != expected_total:
        raise ExportError("Exported membership count does not match GitLab's total. Rerun the export.")
    return project_path, users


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
                raise ExportError("GitLab group project total changed during export.")
            expected_total = int(total)
        for row in rows:
            project_id, project_path = project_identity(row)
            namespace = project_path.rpartition("/")[0]
            if not (namespace == path or (include_subgroups and namespace.startswith(path + "/"))):
                raise ExportError("GitLab returned a project outside the configured group.")
            if project_id in seen_ids or project_path in seen_paths:
                raise ExportError("GitLab group pagination repeated a project.")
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
        raise ExportError("GitLab group project total does not match the complete listing.")
    if not projects:
        raise ExportError("No accessible projects in the GitLab group.")
    return group_id, path, sorted(projects)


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
    group_snapshot = group_projects(client, args.group, args.include_subgroups) if args.group else None
    projects = group_snapshot[2] if group_snapshot else [(args.project, None)]
    profiles, users, emails = {}, {}, {}

    def grants():
        memberships = 0
        for project_id, expected_path in projects:
            project_path, readers = export(client, project_id, profiles, expected_path)
            memberships += len(readers)
            if args.compact and (len(readers) > MAX_PROJECT_READERS or memberships > MAX_MEMBERSHIPS):
                raise ExportError("Compact exports allow 50,000 readers per project and 50 million memberships per group.")
            ids = sorted(readers)
            for user_id in ids:
                email = readers[user_id]
                if email in emails and emails[email] != user_id:
                    raise ExportError("Multiple GitLab users share an email. Resolve the identity conflict first.")
                emails[email] = user_id
                users[user_id] = email
                if not args.compact:
                    yield project_path, user_id
            if args.compact and ids:
                yield project_path, " ".join(map(str, ids))
        if group_snapshot and group_snapshot != group_projects(client, args.group, args.include_subgroups):
            raise ExportError("GitLab group projects changed during export. Rerun the export.")

    write_export(output, grants(), users, compact=args.compact)
    print(f"Exported {len(users)} readers to {output}/users.csv and {output}/project-permissions.csv")


if __name__ == "__main__":
    try:
        main()
    except (ExportError, OSError) as error:
        message = str(error) if isinstance(error, ExportError) else "Could not publish the CSV files."
        print(f"Export failed: {message}", file=sys.stderr)
        sys.exit(1)
