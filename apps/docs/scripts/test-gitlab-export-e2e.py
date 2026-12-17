#!/usr/bin/env python3
"""Exercise the downloadable exporter over HTTPS, in a separate process."""

import csv
from datetime import datetime, timezone
from email.utils import formatdate
import json
import os
import random
from pathlib import Path
import runpy
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit


SCRIPT = Path(__file__).resolve().parents[1] / "public/static/examples/gitlab/export-permissions.py"
TOKEN = "fixture-token-must-not-appear-in-output"
SIM_ROOT = Path(__file__).resolve().parents[2] / "sim"


def member(user_id, **overrides):
    return {"id": user_id, "state": "active", "access_level": 30,
            "expires_at": None, **overrides}


class InheritanceModel:
    """
    A group tree whose effective members follow GitLab's MembersFinder and GroupMembersFinder:
    memberships flow down the tree, invited groups are capped by the invite, the highest role wins,
    and Minimal Access exists only on the top-level group.
    """

    ROOT = "engineering"

    def __init__(self, seed):
        rng = random.Random(seed)
        self.lock = threading.Lock()
        self.requests = 0
        self.people = list(range(1, 1301))
        self.blocked = set(rng.sample(self.people, 20))
        self.groups = [self.ROOT, *(f"{self.ROOT}/g{index}" for index in range(4)),
                       *(f"{self.ROOT}/g{index}/nested" for index in range(4))]
        self.projects = {1000 + index: f"{self.groups[index % len(self.groups)]}/p{index}" for index in range(45)}
        self.direct, self.invites = {}, {}

        def some(count, roles):
            return {user: (rng.choice(roles), rng.choice([None, None, None, "2999-01-01"]))
                    for user in rng.sample(self.people[:1250], count)}

        # Mostly readers, with Guests and Minimal Access users whose role can be raised further down.
        self.direct[self.ROOT] = {user: (rng.choices([5, 10, 20, 30, 50], [2, 4, 40, 50, 4])[0],
                                         "2999-01-01" if rng.random() < 0.01 else None)
                                  for user in self.people[:1000]}
        for group in self.groups[1:]:
            self.direct[group] = some(rng.choice([0, 3, 30]), [10, 20, 30])
        for path in self.projects.values():
            self.direct[path] = some(rng.choice([0, 0, 2, 8]), [10, 20, 40])
        # Teams outside the tree, each invited to several groups and projects.
        self.teams = {500 + index: some(40, [10, 20, 30, 50]) for index in range(3)}
        for path in rng.sample([*self.groups[1:], *self.projects.values()], 15):
            self.invites[path] = (rng.choice(list(self.teams)), rng.choice([10, 20, 30]))

    def with_leaver(self):
        """Two projects with one direct member each, under a parent that loses a reader between them."""
        self.blocked, self.invites = set(), {}
        self.groups, self.projects = [self.ROOT], {1000: f"{self.ROOT}/a", 1001: f"{self.ROOT}/b"}
        self.direct = {self.ROOT: {user: (30, None) for user in range(1, 1001)},
                       f"{self.ROOT}/a": {1290: (30, None)}, f"{self.ROOT}/b": {1291: (30, None)}}
        return self

    def with_shifted_listing(self):
        """More projects than GitLab counts, one of them deleted halfway through the final listing."""
        self.blocked, self.invites, self.groups = set(), {}, [self.ROOT]
        self.direct = {self.ROOT: {1: (30, None)}}
        self.projects = {index: f"{self.ROOT}/p{index}" for index in range(1, 10202)}
        self.listings = 0
        return self

    def effective(self, path):
        parents = [path[:index] for index, char in enumerate(path) if char == "/"]
        best = {}
        for source in (*parents, path):
            team, cap = self.invites.get(source, (None, 0))
            members = self.teams.get(team, {})
            for user, (role, expires) in (*self.direct.get(source, {}).items(),
                                          *((user, (min(role, cap), expires)) for user, (role, expires) in members.items())):
                if role == 5 and path != self.ROOT:
                    continue
                known = best.get(user)
                if known is None or role > known[0]:
                    best[user] = (role, expires)
        return best

    def rows(self, members):
        return [{"id": user, "state": "blocked" if user in self.blocked else "active",
                 "access_level": role, "expires_at": expires} for user, (role, expires) in sorted(members.items())]

    def readers(self, path):
        return sorted(user for user, (role, _) in self.effective(path).items()
                      if role >= 20 and user not in self.blocked)

    def full_read_requests(self):
        return sum(max(1, -(-len(self.effective(path)) // 100)) for path in self.projects.values())


class GitLabFixture(BaseHTTPRequestHandler):
    calls = []
    models = {}

    def inherited(self, scenario, endpoint, query):
        model = self.models[scenario]
        with model.lock:
            model.requests += 1
            if scenario == "inherited-join" and model.requests == 40:
                model.direct[model.ROOT][1290] = (30, None)
            if scenario == "inherited-leave" and model.requests == 40:
                del model.direct[model.ROOT][next(
                    user for user, (role, _) in model.direct[model.ROOT].items() if role >= 20)]
            if scenario == "inherited-leaver" and endpoint == "projects/1001/members/all":
                model.direct[model.ROOT].pop(700, None)
            if scenario == "inherited-demoted" and endpoint == "projects/1001/members/all":
                # GitLab still counts a Minimal Access member of the top-level group.
                model.direct[model.ROOT][700] = (5, None)
            page = int(query.get("page", ["1"])[0])
            if scenario == "inherited-shifted-listing" and endpoint == "groups/7/projects":
                model.listings += page == 1
                if model.listings == 2 and page == 50:
                    model.projects.pop(5, None)
            kind, _, rest = endpoint.partition("/")
            if endpoint in (f"groups/{model.ROOT}", "groups/7"):
                return 200, {"id": 7, "full_path": model.ROOT}, {}
            if endpoint == "groups/7/projects":
                rows = [{"id": key, "path_with_namespace": path} for key, path in sorted(model.projects.items())]
            elif kind == "users":
                user = int(rest)
                return 200, {"id": user, "state": "active", "email": f"user-{user}@example.com",
                             "confirmed_at": "2025-01-01T00:00:00Z"}, {}
            else:
                source, _, listing = rest.partition("/")
                if kind == "projects" and int(source) not in model.projects:
                    return 404, {}, {}
                if kind == "projects" and not listing:
                    path = model.projects[int(source)]
                    team, cap = model.invites.get(path, (None, 0))
                    return 200, {"id": int(source), "path_with_namespace": path, "shared_with_groups": [
                        {"group_id": team, "group_access_level": cap}] if team else []}, {}
                if kind == "groups" and scenario == "inherited-hidden-groups":
                    return 403, {}, {}
                assert listing in ("members", "members/all"), listing
                if kind == "groups" and source.isdigit():
                    rows = model.rows(model.teams[int(source)])
                else:
                    path = unquote(source) if kind == "groups" else model.projects[int(source)]
                    rows = model.rows(model.effective(path) if listing == "members/all" else model.direct.get(path, {}))
                if "user_ids" in query and scenario != "inherited-filter-ignored":
                    wanted = set(map(int, query["user_ids"][0].split(",")))
                    rows = [row for row in rows if row["id"] in wanted]
            shown = rows[(page - 1) * 100:page * 100]
            headers = {"X-Next-Page": str(page + 1) if page * 100 < len(rows) else ""}
            if scenario != "inherited-no-totals" and len(rows) <= 10_000:
                headers["X-Total"] = str(len(rows))
            return 200, shown, headers

    def log_message(self, *_args):
        pass

    def do_GET(self):
        parsed = urlsplit(self.path)
        scenario, endpoint = parsed.path.lstrip("/").split("/api/v4/", 1)
        self.calls.append((scenario, endpoint, parse_qs(parsed.query), time.monotonic()))
        if self.headers.get("PRIVATE-TOKEN") != TOKEN:
            self.reply(401, {"message": "Missing token"})
            return
        if scenario in self.models:
            self.reply(*self.inherited(scenario, endpoint, parse_qs(parsed.query)))
            return
        if scenario == "denied":
            self.reply(403, {"message": TOKEN})
            return
        if scenario in ("retry-429", "retry-503", "retry-date", "retry-exhausted", "retry-truncated") and endpoint.endswith("/members/all"):
            attempts = sum(1 for case, called, _, _ in self.calls if case == scenario and called == endpoint)
            if attempts == 1 or scenario == "retry-exhausted":
                if scenario == "retry-truncated":
                    self.send_response(200)
                    self.send_header("Content-Length", "1000")
                    self.end_headers()
                    self.wfile.write(b"[")
                    self.close_connection = True
                    return
                retry_after = formatdate(time.time() + 4, usegmt=True) if scenario == "retry-date" else "2"
                self.reply(503 if scenario == "retry-503" else 429, {"message": TOKEN}, {"Retry-After": retry_after})
                return
        if scenario.startswith("group"):
            if endpoint in ("groups/engineering", "groups/7"):
                self.reply(200, {"id": 7, "full_path": "engineering"})
                return
            if endpoint == "groups/7/projects":
                query = parse_qs(parsed.query)
                assert query.get("with_shared") == ["false"]
                assert query.get("include_subgroups") == ["true" if scenario == "group-subgroups" else "false"]
                if scenario in ("group-large", "group-scale", "group-too-large"):
                    if scenario == "group-too-large":
                        self.reply(200, [], {"X-Total": "50001"})
                    else:
                        page = int(query.get("page", ["1"])[0])
                        end = 60000 if scenario == "group-scale" else 11200
                        self.reply(200, [{"id": index, "path_with_namespace": f"engineering/project-{index}"}
                                        for index in range(10000 + (page - 1) * 100, min(end, 10000 + page * 100))])
                    return
                changed = scenario == "group-changed" and sum(
                    1 for case, called, _, _ in self.calls if case == scenario and called in ("groups/engineering", "groups/7")) > 1
                projects = [{"id": 91, "path_with_namespace": "engineering/renamed" if changed else "engineering/platform"}]
                relisted = sum(1 for case, called, _, _ in self.calls if case == scenario and called == endpoint) > 2
                if scenario == "group-removed" and relisted:
                    self.reply(200, projects, {"X-Next-Page": "", "X-Total": "1"})
                    return
                if query.get("page", ["1"]) == ["1"]:
                    self.reply(200, projects, {"X-Next-Page": "2", "X-Total": "2"})
                elif scenario == "group-failure":
                    self.reply(503, {})
                else:
                    path = "outside/shared" if scenario == "group-outside" else (
                        "engineering/sub/backend" if scenario == "group-subgroups" else "engineering/backend")
                    self.reply(200, [{"id": 92, "path_with_namespace": path}], {"X-Next-Page": "", "X-Total": "2"})
                return
            if endpoint == "projects/92":
                self.reply(200, {"id": 92, "path_with_namespace": (
                    "engineering/sub/backend" if scenario == "group-subgroups" else "engineering/backend")})
                return
            if endpoint in ("projects/91/members/all", "projects/92/members/all"):
                if scenario in ("group-removed", "group-still-missing") and endpoint.startswith("projects/92/"):
                    self.reply(404, {})
                    return
                if scenario == "group-member-failure" and endpoint.startswith("projects/92/"):
                    self.reply(403, {})
                    return
                members = [member(1)] if endpoint.startswith("projects/91/") else [member(1), member(2)]
                if scenario == "group-duplicate-email" and endpoint.startswith("projects/92/"):
                    members = [member(2)]
                if scenario == "group-empty-project" and endpoint.startswith("projects/92/"):
                    members = []
                self.reply(200, members, {"X-Next-Page": "", "X-Total": str(len(members))})
                return
            if scenario in ("group-large", "group-scale") and endpoint.startswith("projects/"):
                project_id = int(endpoint.split("/")[1])
                if endpoint.endswith("/members/all"):
                    last = 59999 if scenario == "group-scale" else 11199
                    self.reply(200, [member(1)] if project_id == last else [])
                else:
                    self.reply(200, {"id": project_id, "path_with_namespace": f"engineering/project-{project_id}"})
                return
        if endpoint in ("projects/engineering%2Fplatform", "projects/91"):
            if scenario == "redirect":
                self.reply(302, {}, {"Location": "/redirect/api/v4/trap"})
            else:
                self.reply(200, {"id": 91, "path_with_namespace": "engineering/platform",
                                 "repository_access_level": "disabled" if scenario == "issues-only" else "enabled",
                                 "issues_access_level": "enabled", "wiki_access_level": "enabled"})
        elif endpoint == "projects/91/members/all":
            page = parse_qs(parsed.query).get("page", ["1"])[0]
            total = "11" if scenario in ("truncated-membership", "changing-total") else "10"
            if scenario == "changing-total" and page == "2":
                total = "10"
            headers = {} if scenario == "missing-pagination" else {"X-Total": total}
            if scenario == "page-failure" and page == "2":
                self.reply(500, {"message": TOKEN})
            elif scenario == "pagination-loop":
                self.reply(200, [member(1)], {"X-Next-Page": "1"})
            elif scenario == "missing-pagination" and page == "1":
                self.reply(200, [member(i, access_level=10) for i in range(100, 200)])
            elif scenario == "empty":
                self.reply(200, [member(3, access_level=10)])
            elif page == "1":
                self.reply(200, [member(2), member(1)], {**headers, "X-Next-Page": "2"})
            else:
                self.reply(200, [member(3, access_level=10), member(4, state="blocked"),
                                 member(5), member(6, expires_at="2000-01-01"),
                                 member(7), member(8, access_level=15), member(9),
                                 member(10, expires_at=datetime.now(timezone.utc).date().isoformat())],
                           {**headers, "X-Next-Page": ""})
        elif endpoint.startswith("users/"):
            user_id = int(endpoint.split("/")[1])
            email = {1: "ALICE@example.com", 2: "bob@example.com", 7: "carol@example.com"}.get(
                user_id, f"service-{user_id}@example.com")
            if scenario in ("duplicate-email", "group-duplicate-email") and user_id == 2:
                email = "alice@example.com"
            profile = {"id": user_id, "state": "active", "locked": user_id == 9,
                       "bot": user_id == 5, "email": email, "confirmed_at": "2025-01-01T00:00:00Z"}
            if user_id == 2:
                if scenario == "unconfirmed-email":
                    profile["confirmed_at"] = None
                elif scenario == "missing-confirmation":
                    profile.pop("confirmed_at")
                elif scenario == "invalid-confirmation":
                    profile["confirmed_at"] = "not-a-timestamp"
            if scenario == "hidden-email":
                profile.pop("email")
                profile["public_email"] = f"public-alias-{user_id}@example.com"
            if scenario == "wrong-identity":
                profile["id"] = 999
            self.reply(200, profile)
        else:
            self.reply(404, {"message": "Unexpected endpoint"})

    def reply(self, status, body, headers=None):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)


def run():
    report_path = Path(os.environ["GITLAB_EXPORT_REPORT_PATH"])
    report = {"boundary": "CLI subprocess against a local HTTPS GitLab API fixture", "checks": []}
    try:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            cert, key = root / "cert.pem", root / "key.pem"
            subprocess.run([
                "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                "-keyout", str(key), "-out", str(cert), "-subj", "/CN=localhost",
                "-addext", "subjectAltName=IP:127.0.0.1",
            ], check=True, capture_output=True)
            server = ThreadingHTTPServer(("127.0.0.1", 0), GitLabFixture)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.load_cert_chain(cert, key)
            server.socket = tls.wrap_socket(server.socket, server_side=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                for scenario, expected_error in [
                    ("success", None), ("numeric-project", None), ("missing-pagination", None),
                    ("issues-only", None), ("paced", None),
                    ("retry-429", None), ("retry-503", None), ("retry-date", None), ("retry-truncated", None), ("retry-exhausted", "429"),
                    ("unconfirmed-email", None), ("missing-confirmation", None),
                    ("invalid-confirmation", None),
                    ("truncated-membership", "total"), ("changing-total", "changed"),
                    ("hidden-email", "email"), ("duplicate-email", "email"),
                    ("wrong-identity", "identity"), ("denied", "403"),
                    ("page-failure", "500"), ("pagination-loop", "pagination"),
                    ("redirect", "302"), ("empty", "readers"),
                    ("existing-output", "exists"),
                ]:
                    output = root / scenario
                    if scenario == "existing-output":
                        output.mkdir()
                        (output / "users.csv").write_text("keep the previous export")
                    command = [sys.executable, str(SCRIPT), "--gitlab-url",
                               f"https://127.0.0.1:{server.server_port}/{scenario}",
                               "--project", "91" if scenario == "numeric-project" else "engineering/platform",
                               "--output-dir", str(output),
                               "--requests-per-minute", "120" if scenario == "paced" else "600000"]
                    result = subprocess.run(command, capture_output=True, text=True, timeout=20,
                                            env={**os.environ, "GITLAB_EXPORT_TOKEN": TOKEN,
                                                 "SSL_CERT_FILE": str(cert)})
                    assert TOKEN not in result.stdout + result.stderr, "Token leaked in output"
                    if expected_error:
                        assert result.returncode != 0, f"{scenario}: export unexpectedly succeeded"
                        assert expected_error in result.stderr.lower(), (scenario, result.stderr)
                        if scenario == "existing-output":
                            assert (output / "users.csv").read_text() == "keep the previous export"
                        else:
                            assert not output.exists(), f"{scenario}: published a partial export"
                    else:
                        assert result.returncode == 0, (scenario, result.stderr)
                        with (output / "users.csv").open() as handle:
                            users = list(csv.reader(handle))
                        with (output / "project-permissions.csv").open() as handle:
                            grants = list(csv.reader(handle))
                        expected = [["7", "carol@example.com"]] if scenario == "missing-pagination" else [
                            ["1", "alice@example.com"], ["2", "bob@example.com"],
                            ["7", "carol@example.com"]]
                        if scenario in ("unconfirmed-email", "missing-confirmation", "invalid-confirmation"):
                            expected = [["1", "alice@example.com"], ["7", "carol@example.com"]]
                        assert users == [["user_id", "email"], *expected], users
                        assert grants == [["project_path", "user_id"], *[
                            ["engineering/platform", row[0]] for row in expected]], grants
                        parsed = subprocess.run([
                            "bun", "-e", """
import { parseGitLabCsv } from './connectors/gitlab/permission-config/parser'
const directory = process.argv[1]
const users = parseGitLabCsv({filename: 'users.csv', content: await Bun.file(`${directory}/users.csv`).text()}, 'userMapping')
const grants = parseGitLabCsv({filename: 'project-permissions.csv', content: await Bun.file(`${directory}/project-permissions.csv`).text()}, 'projectPermissions')
process.stdout.write(JSON.stringify({
  users, grants,
}))
""", str(output),
                        ], cwd=SIM_ROOT, capture_output=True, text=True, timeout=20)
                        assert parsed.returncode == 0, parsed.stderr
                        assert json.loads(parsed.stdout) == {
                            "users": expected,
                            "grants": [["engineering/platform", row[0]] for row in expected],
                        }, parsed.stdout
                        if scenario == "paced":
                            arrivals = [arrived for case, _, _, arrived in GitLabFixture.calls if case == scenario]
                            # The first request's transit time can consume one pacing interval.
                            minimum_span = (len(arrivals) - 2) * 0.5
                            assert arrivals[-1] - arrivals[0] >= minimum_span, "Requests exceeded the configured rate"
                            report["pacing"] = {"requests": len(arrivals), "requestsPerMinute": 120,
                                                "observedSeconds": arrivals[-1] - arrivals[0],
                                                "minimumSeconds": minimum_span}
                        if scenario in ("retry-429", "retry-503", "retry-date"):
                            arrivals = [arrived for case, endpoint, _, arrived in GitLabFixture.calls
                                        if case == scenario and endpoint.endswith("/members/all")]
                            assert arrivals[1] - arrivals[0] >= 2, "Ignored provider Retry-After"
                    report["checks"].append({"name": scenario, "passed": True})
                for scenario in ("group", "group-compact", "group-subgroups", "group-empty-project", "group-outside", "group-failure", "group-member-failure", "group-duplicate-email", "group-changed", "group-removed", "group-still-missing"):
                    output = root / scenario
                    command = [sys.executable, str(SCRIPT), "--gitlab-url",
                               f"https://127.0.0.1:{server.server_port}/{scenario}", "--group", "engineering",
                               "--output-dir", str(output), "--requests-per-minute", "600000"]
                    if scenario == "group-compact":
                        command.append("--compact")
                    if scenario == "group-subgroups":
                        command.append("--include-subgroups")
                    result = subprocess.run(command, capture_output=True, text=True, timeout=20,
                        env={**os.environ, "GITLAB_EXPORT_TOKEN": TOKEN, "SSL_CERT_FILE": str(cert)})
                    assert TOKEN not in result.stdout + result.stderr
                    if scenario in ("group-outside", "group-failure", "group-member-failure", "group-duplicate-email", "group-still-missing"):
                        assert result.returncode != 0 and not output.exists(), (scenario, result.stderr)
                        error = {"group-outside": "outside", "group-failure": "503", "group-member-failure": "403", "group-duplicate-email": "email", "group-still-missing": "404"}[scenario]
                        assert error in result.stderr.lower(), (scenario, result.stderr)
                    else:
                        assert result.returncode == 0, (scenario, result.stderr)
                        with (output / "users.csv").open() as handle:
                            users = list(csv.reader(handle))
                        with (output / "project-permissions.csv").open() as handle:
                            grants = list(csv.reader(handle))
                        expected_users = [["user_id", "email"], ["1", "alice@example.com"]]
                        expected_grants = [["project_path", "user_id"], ["engineering/platform", "1"]]
                        if scenario != "group-empty-project":
                            expected_users.append(["2", "bob@example.com"])
                            path = "engineering/sub/backend" if scenario == "group-subgroups" else "engineering/backend"
                            expected_grants.extend([[path, "1"], [path, "2"]])
                        if scenario == "group-changed":
                            expected_grants[1] = ["engineering/renamed", "1"]
                        if scenario == "group-removed":
                            expected_users, expected_grants = expected_users[:2], expected_grants[:2]
                        if scenario == "group-compact":
                            expected_grants = [["project_path", "user_ids"], ["engineering/platform", "1"], ["engineering/backend", "1 2"]]
                        assert users == expected_users, users
                        assert grants[0] == expected_grants[0]
                        assert sorted(grants[1:]) == sorted(expected_grants[1:]), grants
                        profiles = [endpoint for case, endpoint, _, _ in GitLabFixture.calls
                                    if case == scenario and endpoint.startswith("users/")]
                        assert len(profiles) == len(set(profiles)), "Fetched a shared user profile more than once"
                        identity_reads = [endpoint for case, endpoint, _, _ in GitLabFixture.calls
                                          if case == scenario and endpoint in ("projects/91", "projects/92")]
                        assert not identity_reads, "Repeated project identities already present in the group listing"
                    report["checks"].append({"name": scenario, "passed": True})
                report["inherited"] = {}
                for scenario in (*(f"inherited-{seed}" for seed in range(6)), "inherited-join", "inherited-leave",
                                 "inherited-leaver", "inherited-demoted", "inherited-shifted-listing", "inherited-filter-ignored", "inherited-no-totals", "inherited-hidden-groups"):
                    model = GitLabFixture.models[scenario] = InheritanceModel(scenario)
                    if scenario in ("inherited-leaver", "inherited-demoted"):
                        model.with_leaver()
                    if scenario == "inherited-shifted-listing":
                        model.with_shifted_listing()
                    before = {path: model.readers(path) for path in model.projects.values()}
                    output = root / scenario
                    result = subprocess.run([
                        sys.executable, str(SCRIPT), "--gitlab-url",
                        f"https://127.0.0.1:{server.server_port}/{scenario}", "--group", "engineering",
                        "--include-subgroups", "--compact", "--output-dir", str(output),
                        "--requests-per-minute", "600000",
                    ], capture_output=True, text=True, timeout=120,
                        env={**os.environ, "GITLAB_EXPORT_TOKEN": TOKEN, "SSL_CERT_FILE": str(cert)})
                    assert result.returncode == 0, (scenario, result.stderr)
                    csv.field_size_limit(10_000_000)
                    with (output / "project-permissions.csv").open() as handle:
                        exported = {path: sorted(map(int, ids.split())) for path, ids in list(csv.reader(handle))[1:]}
                    after = {path: model.readers(path) for path in model.projects.values()}
                    assert after.keys() <= exported.keys() <= before.keys(), scenario
                    for path, readers in after.items():
                        assert exported[path] in (before[path], readers), (scenario, path, "readers differ from a full read")
                    if scenario in ("inherited-join", "inherited-leave"):
                        assert before != after and any(exported[path] == after[path] for path in exported), scenario
                    requests = sum(1 for case, endpoint, _, _ in GitLabFixture.calls
                                   if case == scenario and "/members" in endpoint)
                    full = model.full_read_requests()
                    report["inherited"][scenario] = {"memberRequests": requests, "fullReadRequests": full}
                    if scenario[-1].isdigit():
                        assert requests < full * 0.75, (scenario, requests, full)
                    report["checks"].append({"name": scenario, "passed": True})
                for index, group in enumerate((".", "..", "%2e", "%2e%2e", ".%2e", "%2e.")):
                    output = root / f"invalid-group-{index}"
                    calls = len(GitLabFixture.calls)
                    result = subprocess.run([
                        sys.executable, str(SCRIPT), "--gitlab-url",
                        f"https://127.0.0.1:{server.server_port}/group", "--group", group,
                        "--output-dir", str(output),
                    ], capture_output=True, text=True, timeout=20,
                        env={**os.environ, "GITLAB_EXPORT_TOKEN": TOKEN, "SSL_CERT_FILE": str(cert)})
                    assert result.returncode != 0 and not output.exists()
                    assert TOKEN not in result.stdout + result.stderr
                    assert len(GitLabFixture.calls) == calls, "Sent a token for an invalid group identifier"
                report["checks"].append({"name": "invalid-group-identifiers", "passed": True})
                for scenario in ("group-large", "group-scale", "group-too-large"):
                    output = root / scenario
                    started = time.monotonic()
                    result = subprocess.run([
                        sys.executable, str(SCRIPT), "--gitlab-url",
                        f"https://127.0.0.1:{server.server_port}/{scenario}", "--group", "engineering",
                        "--output-dir", str(output), "--requests-per-minute", "600000",
                    ], capture_output=True, text=True, timeout=600 if scenario == "group-scale" else 60,
                        env={**os.environ, "GITLAB_EXPORT_TOKEN": TOKEN, "SSL_CERT_FILE": str(cert)})
                    if scenario == "group-too-large":
                        assert result.returncode != 0 and not output.exists(), result.stderr
                        assert "50,000-project limit" in result.stderr, result.stderr
                    else:
                        assert result.returncode == 0, result.stderr
                        last = 59999 if scenario == "group-scale" else 11199
                        with (output / "project-permissions.csv").open() as handle:
                            assert list(csv.reader(handle)) == [
                                ["project_path", "user_id"], [f"engineering/project-{last}", "1"]]
                        with (output / "users.csv").open() as handle:
                            assert list(csv.reader(handle)) == [["user_id", "email"], ["1", "alice@example.com"]]
                        if scenario == "group-scale":
                            assert len(result.stderr.splitlines()) > 1, "Large exports need periodic progress for GitLab CI"
                            assert not any(value in result.stderr for value in (TOKEN, "alice@example.com", "engineering/"))
                            calls = [endpoint for case, endpoint, _, _ in GitLabFixture.calls if case == scenario]
                            assert sum(endpoint.endswith("/members/all") for endpoint in calls) == 50000
                            assert len(calls) <= 51005, "Group export repeated per-project identity requests"
                            report["scale"] = {"projects": 50000, "requests": len(calls),
                                               "seconds": time.monotonic() - started,
                                               "permissionBytes": (output / "project-permissions.csv").stat().st_size}
                    report["checks"].append({"name": scenario, "passed": True})
                exporter = runpy.run_path(str(SCRIPT))
                output = root / "large-csv"
                exporter["write_export"](output,
                    ((f"engineering/project-{index:06d}-permissions", 1) for index in range(600001)),
                    {1: "alice@example.com"})
                assert (output / "project-permissions.csv").stat().st_size > 8 * 1024 * 1024
                with (output / "project-permissions.csv").open() as handle:
                    rows = csv.reader(handle)
                    assert next(rows) == ["project_path", "user_id"]
                    assert sum(1 for _ in rows) == 600001
                report["checks"].append({"name": "large-csv", "passed": True})
                writer_globals = exporter["write_export"].__globals__
                # Exercise overflow cleanup without creating a 1 GiB test artifact.
                writer_globals["MAX_BYTES"] = 8 * 1024 * 1024
                writer_globals["MAX_GRANTS"] = 500000
                for scenario, grants in (
                    ("csv-row-bound", (("a/b", 1) for _ in range(500001))),
                    ("csv-byte-bound", (("a/" + "b" * 1000, 1) for _ in range(9000))),
                    ("csv-partial-failure", None),
                ):
                    if scenario == "csv-partial-failure":
                        def interrupted_grants():
                            yield ("a/b", 1)
                            raise exporter["ExportError"]("Provider failed after the first grant")
                        grants = interrupted_grants()
                    output = root / scenario
                    try:
                        exporter["write_export"](output, grants, {1: "alice@example.com"})
                        raise AssertionError(f"{scenario}: export unexpectedly succeeded")
                    except exporter["ExportError"] as error:
                        expected = {"csv-row-bound": "500,000-row limit", "csv-byte-bound": "CSV byte limit",
                                    "csv-partial-failure": "Provider failed after the first grant"}[scenario]
                        assert expected in str(error), str(error)
                        assert not output.exists(), "Published an incomplete CSV pair"
                    report["checks"].append({"name": scenario, "passed": True})
                writer_globals["MAX_BYTES"] = 60
                output = root / "combined-csv-byte-bound"
                try:
                    exporter["write_export"](output, iter([("a/b", 1)]),
                                             {1: "alice@example.com", 2: "bob@example.com"})
                    raise AssertionError("Published two individually small CSVs exceeding the combined limit")
                except exporter["ExportError"] as error:
                    assert "CSV byte limit" in str(error), str(error)
                    assert not output.exists(), "Published an oversized CSV pair"
                report["checks"].append({"name": "combined-csv-byte-bound", "passed": True})
                assert not any(endpoint == "trap" for _, endpoint, _, _ in GitLabFixture.calls)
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
    print(f"Passed {len(report['checks'])} exporter checks. Report: {report_path}")


if __name__ == "__main__":
    run()
