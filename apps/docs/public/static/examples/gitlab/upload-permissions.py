#!/usr/bin/env python3
"""Upload a complete Search permission CSV pair in bounded parts (Python 3.10+)."""

import argparse
import csv
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.client import HTTPException
from itertools import groupby
import json
import os
from pathlib import Path
import ssl
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener


PART_BYTES = 1024 * 1024
PART_ROWS = 5000
MAX_BYTES = 1024 * 1024 * 1024
MAX_PARTS = 4096
PROGRESS_SECONDS = 600
COMPACT_HEADER = ["project_path", "user_ids"]
FILES = {
    "userMapping": (["user_id", "email"], 500_000),
    "projectPermissions": (["project_path", "user_id"], 5_000_000),
}


class UploadError(Exception):
    """The client could not confirm that the complete import succeeded."""


def gitlab_host(url):
    """Normalize an instance URL the way Sim normalizes a source's GitLab host."""
    host = url.strip()
    if host[:8].lower() == "https://":
        host = host[8:]
    elif host[:7].lower() == "http://":
        host = host[7:]
    return host.rstrip("/").strip().lower() or "gitlab.com"


def gitlab_group(value):
    """Compare group paths and numeric IDs as Sim does: trimmed and percent-decoded."""
    raw = value.strip()
    try:
        return unquote(raw, errors="strict")
    except UnicodeError:
        return raw


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward the API key to a redirected origin.
        return None


def project_pairs(handle):
    """Read bounded, two-column pair records. Neither a valid project path nor an ID spans lines."""
    first = True
    while line := handle.readline(8193):
        if len(line) > 8192:
            raise UploadError("Project permission row exceeds the field length limits.")
        if not line.strip():
            continue
        row = next(csv.reader([line], strict=True))
        if len(row) != 2:
            raise UploadError("Expected project_path,user_id pairs.")
        path, user_id = (cell.strip() for cell in row)
        if first and [path, user_id] == FILES["projectPermissions"][0]:
            first = False
            continue
        first = False
        if (not path or len(path) > 1024 or not user_id.isascii() or not user_id.isdecimal()
                or len(user_id) > 16 or user_id.startswith("0") or int(user_id) > 2**53 - 1):
            raise UploadError("Expected project_path,user_id pairs.")
        yield path, user_id


def compact_pairs(source, directory):
    """Pack a project-ordered pair export on disk without another round of GitLab requests."""
    target = directory / source.name
    csv.field_size_limit(4096)
    seen = set()
    memberships = 0
    try:
        with (source.open("r", encoding="utf-8-sig", newline="") as handle,
              target.open("x", encoding="utf-8", newline="") as output):
            before = os.fstat(handle.fileno())
            writer = csv.writer(output, lineterminator="\n")
            writer.writerow(COMPACT_HEADER)
            for path, group in groupby(project_pairs(handle), key=lambda pair: pair[0]):
                if path in seen:
                    raise UploadError("Group all rows for the same project together before using --compact.")
                seen.add(path)
                if len(seen) > 50_000:
                    raise UploadError("Compact imports allow at most 50,000 projects.")
                ids = {}
                for _, user_id in group:
                    memberships += 1
                    ids[user_id] = None
                    if len(ids) > 50_000 or memberships > 50_000_000:
                        raise UploadError("Compact imports allow 50,000 readers per project and 50 million input pairs.")
                writer.writerow([path, " ".join(ids)])
            after = os.fstat(handle.fileno())
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise UploadError("An input CSV changed during staging. Rerun the export.")
    except (csv.Error, UnicodeError):
        raise UploadError("Expected valid UTF-8 project_path,user_id pairs.") from None
    return target


def stage_files(directory, sources):
    """Freeze both input files on disk before declaring counts to the server."""
    manifests, parts = {}, []
    total_bytes = 0
    for field, source in sources.items():
        compact = False
        csv.field_size_limit(4096)
        header, max_rows = FILES[field]
        if (not source.name.strip() or len(source.name) > 255
                or any(ord(char) < 32 or ord(char) == 127 or char in "/\\" for char in source.name)):
            raise UploadError("Use CSV filenames of 1–255 characters without control characters.")
        header_bytes = (",".join(header) + "\n").encode("utf-8")
        content = bytearray(header_bytes)
        row_count, part_rows, part_count = 0, 0, 0

        def save_part():
            nonlocal total_bytes, part_count
            total_bytes += len(content)
            if total_bytes > MAX_BYTES:
                raise UploadError("The complete permission import exceeds 1 GiB.")
            if len(parts) >= MAX_PARTS:
                raise UploadError("The complete permission import exceeds 4,096 parts.")
            path = directory / str(len(parts))
            with path.open("xb") as handle:
                handle.write(content)
            path.chmod(0o600)
            parts.append((field, path))
            part_count += 1

        try:
            with source.open("r", encoding="utf-8-sig", newline="") as handle:
                before = os.fstat(handle.fileno())
                first_record = True
                record_characters = 0
                record_lines = []

                def lines():
                    nonlocal record_characters
                    while True:
                        limit = PART_BYTES if compact else 8192
                        line = handle.readline(limit + 1)
                        if not line:
                            return
                        record_characters += len(line)
                        if record_characters > limit:
                            raise UploadError(f"{field}: CSV record exceeds the field length limits.")
                        record_lines.append(line)
                        yield line

                for row in csv.reader(lines(), strict=True):
                    record_characters = 0
                    record = "".join(record_lines)
                    record_lines.clear()
                    if not row:
                        continue
                    if len(row) != 2:
                        raise UploadError(f"{field}: every CSV record must have exactly two columns.")
                    if first_record:
                        first_record = False
                        cells = [cell.strip() for cell in row]
                        if field == "projectPermissions" and cells == COMPACT_HEADER:
                            compact = True
                            csv.field_size_limit(PART_BYTES)
                            header, max_rows = COMPACT_HEADER, 50_000
                        if cells == header:
                            header_bytes = (record if record.endswith(("\n", "\r")) else record + "\n").encode("utf-8")
                            content = bytearray(header_bytes)
                            continue
                    row_count += 1
                    if row_count > max_rows:
                        raise UploadError(f"{field}: exceeds {max_rows:,} data records.")
                    encoded = (record if record.endswith(("\n", "\r")) else record + "\n").encode("utf-8")
                    if len(header_bytes) + len(encoded) > PART_BYTES:
                        raise UploadError(f"{field}: a CSV record exceeds the part size limit.")
                    if part_rows == PART_ROWS or len(content) + len(encoded) > PART_BYTES:
                        save_part()
                        content = bytearray(header_bytes)
                        part_rows = 0
                    content.extend(encoded)
                    part_rows += 1
                after = os.fstat(handle.fileno())
                if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                    raise UploadError("An input CSV changed during staging. Rerun the export.")
        except (csv.Error, UnicodeError):
            raise UploadError(f"{field}: malformed UTF-8 CSV. Check quoting and field lengths.") from None
        if not row_count:
            raise UploadError(f"{field}: at least one data record is required. Pause search to revoke all access.")
        save_part()
        manifests[field] = {"filename": source.name, "parts": part_count, "rowCount": row_count}
        if compact:
            manifests[field]["format"] = "project-readers"
    return manifests, parts


class Sim:
    def __init__(self, base_url, organization_id, api_key):
        parsed = urlsplit(base_url)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
                or parsed.path not in ("", "/") or parsed.query or parsed.fragment
                or any(ord(char) < 33 for char in base_url)):
            raise UploadError("SIM_BASE_URL must be an HTTPS origin without credentials, path, query, or fragment.")
        if not organization_id:
            raise UploadError("Set SIM_ORG_ID to the organization's identifier.")
        if not api_key or any(char.isspace() for char in api_key):
            raise UploadError("Set SIM_API_KEY to an organization admin's personal API key with Full access.")
        self.url = base_url.rstrip("/") + "/api/v2/organizations/" + quote(organization_id, safe="") + "/search/sources"
        self.api_key = api_key
        self.opener = build_opener(NoRedirects(), HTTPSHandler(context=ssl.create_default_context()))

    def use_source(self, source_id):
        self.source_id = source_id
        self.imports = "/" + quote(source_id, safe="") + "/permissions/imports"

    def find_group_source(self, group, gitlab_url):
        """Return the only GitLab group source configured for this host and group value."""
        host, wanted = gitlab_host(gitlab_url), gitlab_group(group)
        if not wanted or wanted in (".", ".."):
            raise UploadError("Use the group's full path or numeric ID with --group.")
        matches, cursor = {}, None
        for _ in range(1000):
            query = "?limit=100&sortBy=createdAt&sortOrder=asc"
            if cursor:
                query += "&cursor=" + quote(cursor, safe="")
            page = self.request("GET", query, None, retry=True, listing=True)
            for source in page["data"]:
                config = source.get("sourceConfig") if isinstance(source, dict) else None
                if (isinstance(config, dict) and source.get("connectorType") == "gitlab"
                        and isinstance(source.get("id"), str) and source["id"]
                        and config.get("scope") == "group" and config.get("project") in (None, "")
                        and isinstance(config.get("group"), str) and gitlab_group(config["group"]) == wanted
                        and gitlab_host(config["host"] if isinstance(config.get("host"), str) else "") == host):
                    matches[source["id"]] = None
            cursor = page["nextCursor"]
            if cursor is None:
                break
        else:
            raise UploadError("Sim returned too many source pages.")
        label = self.error_message(f"{host} group {group.strip()}")
        if not matches:
            raise UploadError(f"No GitLab source is configured for {label}. Use the same group path or "
                              "numeric ID and host as the source's settings, or set SIM_SOURCE_ID.")
        if len(matches) > 1:
            raise UploadError(f"{len(matches)} GitLab sources are configured for {label} "
                              f"({', '.join(self.error_message(match) for match in matches)}). Set SIM_SOURCE_ID.")
        return next(iter(matches))

    def error_message(self, message):
        redacted = message.replace(self.api_key, "[redacted]")
        return " ".join("".join(char if char.isprintable() else " " for char in redacted).split())[:1024]

    def discover(self, revision, import_id=None):
        payload = {"sourceId": self.source_id, "expectedRevision": revision}
        if import_id:
            payload["importId"] = import_id
        result = self.request("POST", "/discoveries", payload, retry_rate_limited=True)
        discovery_id = result.get("discoveryId")
        if discovery_id is None and result.get("status") == "ready":
            return {}
        if not isinstance(discovery_id, str) or not discovery_id or len(discovery_id) > 255:
            raise UploadError("Sim returned an invalid discovery identifier.")
        path = "/discoveries/" + quote(discovery_id, safe="")
        previous = None
        last_progress = time.monotonic()
        deadline = last_progress + 7200
        while result.get("status") == "pending":
            now = time.monotonic()
            if now >= deadline:
                raise UploadError("Group discovery timed out. Check the source and retry.")
            count = result.get("projects")
            if type(count) is not int:
                count = 0
            if count != previous or now - last_progress >= PROGRESS_SECONDS:
                message = f"GitLab discovery — {count:,} projects listed" if count else "Discovering GitLab projects…"
                print(message, file=sys.stderr, flush=True)
                previous = count
                last_progress = now
            time.sleep(5)
            result = self.request("GET", path, None, retry=True)
            if result.get("discoveryId") != discovery_id:
                raise UploadError("Sim returned a different discovery identifier.")
        if result.get("status") != "ready":
            if isinstance(result.get("error"), str) and result["error"]:
                raise UploadError(self.error_message(result["error"]))
            raise UploadError("GitLab discovery failed. Check group access and retry the upload.")
        if type(result.get("projects")) is int:
            print(f"GitLab discovery complete — {result['projects']:,} projects listed", file=sys.stderr)
        return {"discoveryId": discovery_id}

    def request(self, method, suffix, payload, *, retry=False, retry_rate_limited=False, listing=False):
        body = None if payload is None else json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        for attempt in range(5):
            request = Request(self.url + suffix, data=body, method=method, headers={
                "X-API-Key": self.api_key, "Accept": "application/json", "Content-Type": "application/json",
            })
            delay = min(2 ** attempt, 30)
            try:
                limit = 4 * 1024 * 1024 if listing else 65536
                with self.opener.open(request, timeout=360) as response:
                    raw = response.read(limit + 1)
                if len(raw) > limit:
                    raise UploadError("Sim returned an oversized response.")
                result = json.loads(raw)
                if listing:
                    cursor = result.get("nextCursor") if isinstance(result, dict) else None
                    if (not isinstance(result, dict) or not isinstance(result.get("data"), list)
                            or not (cursor is None or isinstance(cursor, str) and 0 < len(cursor) <= 4096)):
                        raise UploadError("Sim returned an invalid response.")
                    return result
                if not isinstance(result, dict) or not isinstance(result.get("data"), dict):
                    raise UploadError("Sim returned an invalid response.")
                return result["data"]
            except HTTPError as error:
                status, retry_after = error.code, error.headers.get("Retry-After")
                message = ""
                try:
                    raw = error.read(65537)
                    result = json.loads(raw) if len(raw) <= 65536 else None
                    detail = result.get("error") if isinstance(result, dict) else None
                    if isinstance(detail, dict) and isinstance(detail.get("message"), str):
                        message = self.error_message(detail["message"])
                except (ValueError, UnicodeError, OSError, HTTPException):
                    pass
                finally:
                    error.close()
                reason = f": {message}" if message else "; the upload did not finish."
                if status == 409:
                    raise UploadError(f"Import conflict (HTTP 409){reason} Rerun the job from the revision read and export; do not force a newer revision.") from None
                can_retry = (retry or retry_rate_limited) if status == 429 else (retry and 500 <= status <= 599)
                if attempt == 4 or not can_retry:
                    raise UploadError(f"Sim {method} failed (HTTP {status}){reason}") from None
                if retry_after:
                    try:
                        delay = max(delay, int(retry_after) if retry_after.isdigit() else
                                    (parsedate_to_datetime(retry_after) - datetime.now(timezone.utc)).total_seconds())
                    except (ValueError, TypeError, OverflowError):
                        pass
                    if delay > 300:
                        raise UploadError("Sim requested a retry after more than five minutes. Rerun the job later.") from None
            except (URLError, OSError, HTTPException):
                if not retry or attempt == 4:
                    raise UploadError("Sim connection failed. Check HTTPS trust and network access; the upload may need to be retried.") from None
            except (ValueError, UnicodeError):
                raise UploadError("Sim returned invalid JSON.") from None
            time.sleep(delay)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", required=True, choices=["gitlab"])
    parser.add_argument("--expected-revision", type=int,
                        help="Source revision read before exporting these CSVs")
    parser.add_argument("--user-mapping", type=Path)
    parser.add_argument("--project-permissions", type=Path)
    parser.add_argument("--compact", action="store_true",
                        help="Pack existing project_path,user_id rows ordered by project for a group source")
    parser.add_argument("--group", help="Find the group source by its configured path or numeric ID "
                                        "instead of SIM_SOURCE_ID (requires --gitlab-url)")
    parser.add_argument("--gitlab-url", help="HTTPS instance URL configured as the source's host")
    parser.add_argument("--find-source", action="store_true",
                        help="Print the --group source's ID and permission revision, then exit")
    args = parser.parse_args()
    upload_args = (args.expected_revision, args.user_mapping, args.project_permissions)
    if args.find_source:
        if not args.group or any(value is not None for value in upload_args) or args.compact:
            parser.error("--find-source requires --group and takes no upload arguments.")
    elif any(value is None for value in upload_args):
        parser.error("--expected-revision, --user-mapping and --project-permissions are required.")
    if (args.group is None) != (args.gitlab_url is None):
        parser.error("--group and --gitlab-url must be used together.")
    source_id = os.environ.get("SIM_SOURCE_ID")
    if args.group is not None and source_id:
        parser.error("Use either SIM_SOURCE_ID or --group, not both.")
    if not args.find_source and args.expected_revision < 1:
        raise UploadError("Use the positive source revision read before the export.")
    if args.group is None and not source_id:
        raise UploadError("Set SIM_SOURCE_ID to the existing source's identifier, or pass --group and --gitlab-url.")
    client = Sim(os.environ.get("SIM_BASE_URL", "https://www.sim.ai"),
                 os.environ.get("SIM_ORG_ID"), os.environ.get("SIM_API_KEY"))
    client.use_source(source_id or client.find_group_source(args.group, args.gitlab_url))
    if args.find_source:
        result = client.request("GET", "/" + quote(client.source_id, safe="") + "/permissions", None, retry=True)
        if type(result.get("revision")) is not int:
            raise UploadError("Sim returned an invalid permission revision.")
        print(json.dumps({"sourceId": client.source_id, "revision": result["revision"]}))
        return
    with tempfile.TemporaryDirectory(prefix="sim-permission-import-") as temporary:
        directory = Path(temporary)
        projects = args.project_permissions
        if args.compact:
            packed = directory / "packed"
            packed.mkdir()
            projects = compact_pairs(projects, packed)
        manifests, parts = stage_files(directory, {
            "userMapping": args.user_mapping, "projectPermissions": projects,
        })
        created = client.request("POST", client.imports, {
            **client.discover(args.expected_revision),
            "provider": args.provider, "expectedRevision": args.expected_revision, **manifests,
        })
        import_id = created.get("id")
        if not isinstance(import_id, str) or not import_id or len(import_id) > 255:
            raise UploadError("Sim returned an invalid import identifier.")
        suffix = client.imports + "/" + quote(import_id, safe="")
        last_progress = time.monotonic()
        for number, (field, path) in enumerate(parts):
            result = client.request("PUT", f"{suffix}/parts/{number}", {
                "field": field, "content": path.read_text(encoding="utf-8"),
            }, retry=True)
            if type(result.get("nextPart")) is not int or result["nextPart"] != number + 1:
                raise UploadError("Sim returned an unexpected part number; the import was not completed.")
            if number == 0 or time.monotonic() - last_progress >= PROGRESS_SECONDS:
                print(f"Uploaded {number + 1:,} of {len(parts):,} permission parts", file=sys.stderr, flush=True)
                last_progress = time.monotonic()
        discovery = client.discover(args.expected_revision, import_id)
        result = client.request("POST", suffix + "/complete", discovery, retry=True)
        if type(result.get("revision")) is not int or result["revision"] <= args.expected_revision:
            raise UploadError("Sim returned an invalid completed revision.")
        print(json.dumps({"revision": result["revision"]}))


if __name__ == "__main__":
    try:
        main()
    except (UploadError, OSError) as error:
        message = str(error) if isinstance(error, UploadError) else "Could not read or stage the CSV files."
        print(f"Upload failed: {message}", file=sys.stderr)
        sys.exit(1)
