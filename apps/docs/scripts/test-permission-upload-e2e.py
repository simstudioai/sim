#!/usr/bin/env python3
"""Exercise the downloadable uploader through a local HTTPS import service."""

import csv
import io
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit


SCRIPT = Path(__file__).resolve().parents[1] / "public/static/examples/gitlab/upload-permissions.py"
TOKEN = "fixture-api-key-must-not-appear-in-output"
PREFIX = "/api/v2/organizations/org-fixture/search/sources/source-fixture/permissions/imports"
GROUP_ERROR = "The CSV contains projects outside the configured GitLab group."
REVISION_ERROR = "Permissions changed. Export a new snapshot using the current revision."


DISCOVERY = '/api/v2/organizations/org-fixture/search/sources/discoveries'
SOURCES = "/api/v2/organizations/org-fixture/search/sources"
LOOKUPS = ("find-by-path", "find-by-id", "find-source", "find-none", "find-many", "source-and-group")


def gitlab_source(source_id, group, host="gitlab.example.com", **config):
    return {"id": source_id, "connectorType": "gitlab",
            "sourceConfig": {"host": host, "scope": "group", "group": group, **config}}


def source_pages(scenario):
    """Decoys on the first page and the real match behind a cursor, as Sim pages the list."""
    decoys = [gitlab_source("other-host", "team/a", host="gitlab.com"),
              gitlab_source("project-scope", "team/a", scope="project", project="team/a/app"),
              gitlab_source("subgroup", "team/a/sub"), gitlab_source("other-id", "43"),
              {"id": "github", "connectorType": "github", "sourceConfig": {"group": "team/a"}}]
    matches = [gitlab_source("source-fixture", "42" if scenario == "find-by-id" else "team/a")]
    if scenario == "find-many":
        matches.append(gitlab_source("source-duplicate", "team%2Fa", includeSubgroups="true"))
    return [decoys, [] if scenario == "find-none" else matches]


class ImportFixture(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        state = self.server.state
        state["requests"].append((self.command, self.path, b"", time.monotonic()))
        assert self.headers.get("X-API-Key") == TOKEN
        if self.path.startswith(SOURCES + "?"):
            query = parse_qs(urlsplit(self.path).query)
            assert query["limit"] == ["100"] and query["sortOrder"] == ["asc"]
            pages = source_pages(state["scenario"])
            if "cursor" not in query:
                return self.reply(200, {"data": pages[0], "nextCursor": "page 2/next"})
            assert query["cursor"] == ["page 2/next"]
            return self.reply(200, {"data": pages[1], "nextCursor": None})
        if self.path == SOURCES + "/source-fixture/permissions":
            return self.reply(200, {"data": {"revision": 17}})
        assert self.path == DISCOVERY + "/" + state["discovery"]
        state["ready"] = True
        return self.reply(200, {"data": {"discoveryId": state["discovery"], "status": "ready", "projects": 50000}})

    def do_POST(self):
        self.handle_request()

    def do_PUT(self):
        self.handle_request()

    def handle_request(self):
        state = self.server.state
        raw = self.rfile.read(int(self.headers["Content-Length"]))

        state["requests"].append((self.command, self.path, raw, time.monotonic()))
        if self.headers.get("X-API-Key") != TOKEN:
            return self.reply(401, {})
        payload = json.loads(raw)
        if self.path == DISCOVERY:
            assert self.command == "POST"
            assert payload["sourceId"] == "source-fixture" and payload["expectedRevision"] == 17
            if state["scenario"] == "retry" and state["creates"] and not state.get("throttled"):
                state["throttled"] = True
                return self.reply(429, {}, {"Retry-After": "1"})
            if state["scenario"] != "record-bound":
                return self.reply(200, {"data": {"status": "ready", "projects": 0}})
            if state["creates"]:
                assert payload["importId"] == "import-fixture" and len(state["parts"]) == 3
            state["discovery"] = "initial" if not state["creates"] else "final"
            state["ready"] = False
            return self.reply(200, {"data": {"discoveryId": state["discovery"], "status": "pending", "projects": 100}})
        if state["scenario"] == "record-bound" and self.command == "POST":
            assert state["ready"] and payload["discoveryId"] == ("initial" if self.path == PREFIX else "final")
        if self.path == PREFIX:
            assert self.command == "POST"
            state["creates"] += 1
            if state["scenario"] == "redirect":
                self.send_response(307)
                self.send_header("Location", "/trap")
                self.end_headers()
                return
            if state["scenario"] == "create-throttled":
                return self.reply(429, {}, {"Retry-After": "1"})
            if state["scenario"] == "create-unavailable":
                return self.reply(503, {"error": {"message": TOKEN}})
            assert payload["provider"] == "gitlab" and payload["expectedRevision"] == 17
            state["manifest"] = payload
            return self.reply(201, {"data": {"id": "import-fixture", "expiresAt": "2099-01-01T00:00:00Z"}})
        if self.path.startswith(PREFIX + "/import-fixture/parts/"):
            assert self.command == "PUT"
            number = int(self.path.rsplit("/", 1)[1])
            if state["scenario"] == "validation-error":
                return self.reply(400, {"error": {
                    "message": GROUP_ERROR + "\nCredential: " + TOKEN,
                    "details": {"csv": "private-csv-contents", "token": TOKEN},
                    "stack": "private-server-stack",
                }})
            if state["scenario"] == "conflict":
                return self.reply(409, {"error": {"message": REVISION_ERROR}})
            attempts = state["attempts"].setdefault(number, [])
            attempts.append(raw)
            if state["scenario"] == "retry" and number == 1 and len(attempts) == 1:
                return self.reply(429, {}, {"Retry-After": "1"})
            if number in state["parts"]:
                assert state["parts"][number] == payload, "Retried a part with different data"
            else:
                assert number == len(state["parts"]), "Skipped or reordered a part"
                expected_field = "userMapping" if number < state["manifest"]["userMapping"]["parts"] else "projectPermissions"
                assert payload["field"] == expected_field
                assert len(payload["content"].encode("utf-8")) <= 1024 * 1024
                rows = list(csv.reader(io.StringIO(payload["content"], newline=""), strict=True))
                if state["scenario"] == "padded-headers":
                    rows = [[cell.strip() for cell in row] for row in rows]
                header = ["user_id", "email"] if expected_field == "userMapping" else ["project_path", "user_id"]
                if state["scenario"] in ("compact", "pack-pairs") and expected_field == "projectPermissions":
                    header = ["project_path", "user_ids"]
                    assert state["manifest"][expected_field]["format"] == "project-readers"
                assert rows[0] == header and 1 <= len(rows) - 1 <= 5000
                state["parts"][number] = payload
                state["rows"][expected_field].extend(rows[1:])
            if state["scenario"] == "retry" and number == 0 and len(attempts) == 1:
                self.connection.shutdown(socket.SHUT_RDWR)
                self.connection.close()
                return
            return self.reply(200, {"data": {"nextPart": number + 1}})
        if self.path == PREFIX + "/import-fixture/complete":
            assert self.command == "POST"
            state["completes"] += 1
            assert payload == ({"discoveryId": "final"} if state["scenario"] == "record-bound" else {})
            assert len(state["parts"]) == sum(state["manifest"][key]["parts"] for key in state["rows"])
            for key in state["rows"]:
                assert len(state["rows"][key]) == state["manifest"][key]["rowCount"]
            state["published"] = True
            if state["scenario"] == "retry" and state["completes"] == 1:
                return self.reply(503, {"error": {"message": TOKEN}}, {"Retry-After": "0"})
            return self.reply(200, {"data": {"revision": 18}})
        raise AssertionError("Unexpected request or credential redirect")

    def reply(self, status, body, headers=None):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)


def run():
    report_path = Path(os.environ["PERMISSION_UPLOAD_REPORT_PATH"])
    report = {"boundary": "Python CLI subprocess and local HTTPS import service", "checks": []}
    try:
        with tempfile.TemporaryDirectory(prefix="permission-upload-e2e-") as directory:
            root = Path(directory)
            cert, key = root / "cert.pem", root / "key.pem"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                            "-keyout", str(key), "-out", str(cert), "-days", "1",
                            "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1"],
                           check=True, capture_output=True)
            server = ThreadingHTTPServer(("127.0.0.1", 0), ImportFixture)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(cert, key)
            server.socket = context.wrap_socket(server.socket, server_side=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                for scenario in ("parts", "compact", "pack-pairs", "split-project", "malformed-pair", "record-bound", "padded-headers", "retry", "validation-error", "conflict", "redirect", "create-unavailable", "create-throttled",
                                 *LOOKUPS, "malformed", "invalid-utf8", "empty", "too-many-users"):
                    started = time.monotonic()
                    state = {"scenario": scenario, "requests": [], "creates": 0, "completes": 0,
                             "attempts": {}, "parts": {}, "rows": {"userMapping": [], "projectPermissions": []},
                             "published": False}
                    server.state = state
                    users, grants = root / "users.csv", root / "project-permissions.csv"
                    users.write_text('\ufeffuser_id,email\r\n"1","alice@example.com"\r\n\r\n1,alice@example.com\r\n', encoding="utf-8")
                    expected = [["équipe/" + "é" * 600, "1"] for _ in range(6001)] if scenario == "parts" else [["team/project", "1"]] * (6001 if scenario == "record-bound" else 1)
                    with grants.open("w", encoding="utf-8", newline="") as handle:
                        writer = csv.writer(handle, quoting=csv.QUOTE_ALL)
                        writer.writerow(["project_path", "user_id"])
                        writer.writerows(expected)
                    if scenario == "compact":
                        expected = [[f"team/repo-{i}", " ".join(map(str, range(1, 4001)))] for i in range(65)]
                        with grants.open("w", newline="") as handle:
                            writer = csv.writer(handle)
                            writer.writerow(["project_path", "user_ids"])
                            writer.writerows(expected)
                    elif scenario == "split-project":
                        grants.write_text("team/a,1\nteam/b,1\nteam/a,2\n")
                    elif scenario == "malformed-pair":
                        grants.write_text("team/a,1 2\n")
                    elif scenario == "pack-pairs":
                        grants.write_text("project_path,user_id\nteam/a,1\nteam/a,2\nteam/b,1\n")
                        expected = [["team/a", "1 2"], ["team/b", "1"]]
                    if scenario == "malformed":
                        grants.write_text('project_path,user_id\n"unclosed,1\n')
                    elif scenario == "invalid-utf8":
                        grants.write_bytes(b"project_path,user_id\nteam/\xff,1\n")
                    elif scenario == "empty":
                        grants.write_text("project_path,user_id\n")
                    elif scenario == "too-many-users":
                        with users.open("w") as handle:
                            handle.write("user_id,email\n")
                            for _ in range(500001):
                                handle.write("1,alice@example.com\n")
                    elif scenario == "padded-headers":
                        users.write_text(" user_id , email \n 1 , alice@example.com \n")
                        grants.write_text(" project_path , user_id \n team/project , 1 \n")
                    env = {**os.environ, "SIM_BASE_URL": f"https://127.0.0.1:{server.server_port}",
                           "SIM_ORG_ID": "org-fixture", "SIM_SOURCE_ID": "source-fixture",
                           "SIM_API_KEY": TOKEN, "SSL_CERT_FILE": str(cert)}
                    lookup = []
                    if scenario in LOOKUPS:
                        lookup = ["--group", " 42 " if scenario == "find-by-id" else "team/a",
                                  "--gitlab-url", "https://GitLab.example.com/"]
                        if scenario != "source-and-group":
                            env.pop("SIM_SOURCE_ID")
                    upload = [] if scenario == "find-source" else [
                        "--expected-revision", "17",
                        *(["--compact"] if scenario in ("pack-pairs", "split-project", "malformed-pair") else []),
                        "--user-mapping", str(users), "--project-permissions", str(grants)]
                    result = subprocess.run([
                        sys.executable, str(SCRIPT), "--provider", "gitlab", *lookup, *upload,
                        *(["--find-source"] if scenario == "find-source" else []),
                    ], capture_output=True, text=True, timeout=45, env=env)
                    assert TOKEN not in result.stdout + result.stderr, "API key leaked"
                    listed = [r[1] for r in state["requests"] if r[1].startswith(SOURCES + "?")]
                    assert len(listed) == (2 if scenario in LOOKUPS and scenario != "source-and-group" else 0), \
                        "Listed sources without --group or stopped before the last page"
                    if scenario == "find-source":
                        assert result.returncode == 0, result.stderr
                        assert json.loads(result.stdout) == {"sourceId": "source-fixture", "revision": 17}
                        assert [r[1] for r in state["requests"]][2:] == [SOURCES + "/source-fixture/permissions"]
                    elif scenario in ("parts", "compact", "pack-pairs", "record-bound", "padded-headers", "retry",
                                      "find-by-path", "find-by-id"):
                        assert result.returncode == 0, result.stderr
                        assert json.loads(result.stdout)["revision"] == 18
                        assert state["published"] and state["creates"] == 1
                        assert state["rows"]["projectPermissions"] == expected
                        assert state["rows"]["userMapping"] == [["1", "alice@example.com"]] * (1 if scenario == "padded-headers" else 2)
                        if scenario == "parts":
                            assert state["manifest"]["projectPermissions"]["parts"] > 2, "Did not split on UTF-8 bytes"
                        elif scenario in ("record-bound", "compact"):
                            assert state["manifest"]["projectPermissions"]["parts"] == 2
                            if scenario == "compact":
                                assert result.stderr.strip(), "Multi-part imports must report progress separately from stdout"
                                assert "alice@example.com" not in result.stderr and "team/repo-" not in result.stderr
                        elif scenario == "retry":
                            assert len(state["attempts"][0]) == 2 and len(state["attempts"][1]) == 2
                            assert state["throttled"] and state["completes"] == 2
                            for attempts in state["attempts"].values():
                                assert len(set(attempts)) == 1, "Retry changed the request body"
                            arrivals = [entry[3] for entry in state["requests"] if entry[1].endswith("/parts/1")]
                            assert arrivals[1] - arrivals[0] >= 1, "Ignored Retry-After"
                    else:
                        assert result.returncode != 0, f"{scenario}: upload unexpectedly succeeded"
                        assert not state["published"] and state["completes"] == 0
                        if scenario in ("malformed", "invalid-utf8", "empty", "too-many-users", "split-project", "malformed-pair",
                                        "source-and-group"):
                            assert not state["requests"], "Started an import before validating both files"
                            if scenario == "source-and-group":
                                assert "not both" in result.stderr, result.stderr
                        elif scenario in ("find-none", "find-many"):
                            assert len(state["requests"]) == 2, "Uploaded without exactly one matching source"
                            assert ("No GitLab source" if scenario == "find-none"
                                    else "2 GitLab sources") in result.stderr, result.stderr
                            if scenario == "find-many":
                                assert "source-fixture" in result.stderr and "source-duplicate" in result.stderr
                        elif scenario in ("validation-error", "conflict"):
                            assert [r[1] for r in state["requests"]] == [DISCOVERY, PREFIX, PREFIX + "/import-fixture/parts/0"], "Retried a conflicting revision or started over"
                            expected_error = GROUP_ERROR if scenario == "validation-error" else REVISION_ERROR
                            assert expected_error in result.stderr, "Discarded Sim's actionable error message"
                            assert ("HTTP 400" if scenario == "validation-error" else "HTTP 409") in result.stderr
                            assert "private-csv-contents" not in result.stderr and "private-server-stack" not in result.stderr
                            assert len(result.stderr.splitlines()) == 1, "Diagnostic contains raw multiline server output"
                        else:
                            assert [r[1] for r in state["requests"]] == [DISCOVERY, PREFIX], "Retried create or followed a redirect"
                    report["checks"].append({"name": scenario, "passed": True,
                                             "seconds": round(time.monotonic() - started, 3)})
                report["passed"] = True
            finally:
                server.shutdown()
                server.server_close()
                thread.join()
    except Exception as error:
        report["passed"] = False
        report["error"] = str(error)
        raise
    finally:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, indent=2) + "\n")
    print(f"Passed {len(report['checks'])} uploader checks. Report: {report_path}")


if __name__ == "__main__":
    run()
