"""Disposable native signup proof. Only loopback SMTP and HTTP; never relay mail."""
import email.policy
import http.client
import http.cookies
import json
import os
import pathlib
import secrets
import socketserver
import subprocess
import sys
import time
import urllib.parse
from email.parser import BytesParser
from email.utils import getaddresses
from html.parser import HTMLParser

RECIPIENT = "registration_proof@example.invalid"
USERNAME = "registration_proof"
LIMIT = 128 * 1024
ORIGIN = "http://localhost:18080"


def require(condition, message):
    if not condition:
        raise AssertionError(message)


class CaptureSMTP(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(10)
        accepted = False
        self.wfile.write(b"220 proof.local ESMTP\r\n")
        for _ in range(64):
            line = self.rfile.readline(8193)
            if not line or len(line) > 8192:
                return
            command = line.strip()
            upper = command.upper()
            if upper.startswith((b"EHLO ", b"HELO ")):
                self.wfile.write(b"250 proof.local\r\n")
            elif upper.startswith(b"MAIL FROM:"):
                accepted = False
                self.wfile.write(b"250 OK\r\n")
            elif upper.startswith(b"RCPT TO:"):
                address = command[8:].strip().split(b" ", 1)[0].strip(b"<>")
                accepted = address.lower() == RECIPIENT.encode()
                self.wfile.write(b"250 OK\r\n" if accepted else b"550 Test recipient only\r\n")
            elif upper == b"DATA" and accepted:
                self.wfile.write(b"354 End with dot\r\n")
                body = bytearray()
                while True:
                    part = self.rfile.readline(8193)
                    if not part or len(part) > 8192 or len(body) + len(part) > LIMIT:
                        self.wfile.write(b"552 Message too large\r\n")
                        return
                    if part == b".\r\n":
                        break
                    body.extend(part[1:] if part.startswith(b"..") else part)
                target = self.server.directory / "welcome.eml"
                if target.exists():
                    self.wfile.write(b"452 Only one fixture message allowed\r\n")
                    return
                temporary = target.with_suffix(".partial")
                temporary.write_bytes(body)
                temporary.replace(target)
                accepted = False
                self.wfile.write(b"250 Captured\r\n")
            elif upper == b"RSET":
                accepted = False
                self.wfile.write(b"250 OK\r\n")
            elif upper == b"NOOP":
                self.wfile.write(b"250 OK\r\n")
            elif upper == b"QUIT":
                self.wfile.write(b"221 Bye\r\n")
                return
            else:
                self.wfile.write(b"503 Unsupported fixture command\r\n")


def serve(directory):
    with socketserver.TCPServer(("127.0.0.1", 0), CaptureSMTP) as server:
        server.directory = directory
        port = directory / "smtp-port"
        temporary = port.with_suffix(".partial")
        temporary.write_text(str(server.server_address[1]))
        temporary.replace(port)
        server.serve_forever()


class FormHTML(HTMLParser):
    def __init__(self, body):
        super().__init__(convert_charrefs=True)
        self.inputs = {}
        self.links = []
        self.feed(body)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "input" and attrs.get("name"):
            self.inputs[attrs["name"]] = attrs.get("value", "")
        if tag == "a" and attrs.get("href"):
            self.links.append(attrs["href"])


def request(method, path, fields=None, cookie=None, hx=False):
    require(path.startswith("/") and not path.startswith("//"), "Nonlocal HTTP path")
    # Identify this disposable client accurately, as the native HTTP policy requires.
    headers = {"Host": "localhost:18080", "User-Agent": "Qwerty-Native-Acceptance/1.0"}
    if cookie:
        headers["Cookie"] = cookie
    if hx:
        headers["HX-Request"] = "true"
    body = None
    if fields is not None:
        body = urllib.parse.urlencode(fields)
        headers.update({"Content-Type": "application/x-www-form-urlencoded", "Origin": ORIGIN})
    connection = http.client.HTTPConnection("127.0.0.1", 18080, timeout=15)
    try:
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        data = response.read(1024 * 1024 + 1)
        require(len(data) <= 1024 * 1024, "HTTP fixture response too large")
        return response.status, response.headers, data.decode("utf-8", errors="replace")
    finally:
        connection.close()


def db_assert(script):
    result = subprocess.run(
        ["docker", "exec", "qwerty-integration-mongo", "mongosh", "--quiet", "qwerty-integration", "--eval", script],
        capture_output=True, timeout=20, check=False,
    )
    require(result.returncode == 0, "Unexpected disposable database state")


def read_confirmation(directory):
    message_file = directory / "welcome.eml"
    message = BytesParser(policy=email.policy.default).parsebytes(message_file.read_bytes())
    require([address.lower() for _, address in getaddresses(message.get_all("To", []))] == [RECIPIENT],
            "Unexpected welcome recipient")
    body = message.get_body(preferencelist=("html",))
    require(body is not None, "Welcome email has no HTML body")
    links = []
    for href in FormHTML(body.get_content()).links:
        url = urllib.parse.urlsplit(href)
        if url.path == "/register/complete":
            require(url.hostname == "localhost" and url.scheme in ("http", "https"), "Unexpected confirmation origin")
            links.append(url)
    require(len(links) == 1, "Expected exactly one welcome confirmation")
    fields = urllib.parse.parse_qs(links[0].query, strict_parsing=True)
    require(set(fields) == {"token"} and len(fields["token"]) == 1, "Invalid confirmation link")
    token = fields["token"][0]
    require(token.startswith("rc1."), "Expected current encrypted confirmation format")
    return token


def verify_pending(token):
    path = "/register/complete?" + urllib.parse.urlencode({"token": token})
    empty = 'assert(db.User.countDocuments({username:"registration_proof"})===0); assert(db.RegistrationConfirmation.countDocuments({})===0)'
    db_assert(empty)
    status, headers, _ = request("HEAD", path)
    require(status == 200 and headers.get("Cache-Control") == "no-store", "Confirmation HEAD not read-only")
    status, headers, page = request("GET", path)
    require(status == 200 and headers.get("Cache-Control") == "no-store", "Confirmation page not served")
    require(FormHTML(page).inputs.get("token") == token, "Confirmation form missing")
    db_assert(empty)


def begin(directory):
    for _ in range(60):
        status, _, page = request("GET", "/register")
        form = FormHTML(page)
        if status == 200 and {"displayName", "username", "emailAddress"} <= set(form.inputs):
            break
        # Only an expected closed-policy transition is retryable. Do not keep
        # requesting after an authorization or other unexpected refusal.
        require(status in (200, 404), f"Unexpected signup HTTP status {status}")
        time.sleep(0.25)
    else:
        # Fixed structural evidence only; never emit a response body or credentials.
        raise AssertionError(f"Native signup did not open (HTTP {status}, expected fields present: {len({'displayName', 'username', 'emailAddress'} & set(form.inputs))}/3)")
    status, _, page = request("GET", "/register/secret")
    require(status == 200, "Native signup form fields unavailable")
    secret = FormHTML(page).inputs.get("secret")
    require(bool(secret), "Missing native signup form value")
    password = secrets.token_hex(24)
    (directory / "registration-redactions").write_text(secret + "\n" + password + "\n")
    status, _, _ = request("POST", "/register", {
        "displayName": "Registration Proof", "username": USERNAME,
        "emailAddress": RECIPIENT, "secret": secret,
    }, hx=True)
    require(status == 200, "Native signup submission failed")
    message_file = directory / "welcome.eml"
    for _ in range(40):
        if message_file.exists():
            break
        time.sleep(0.2)
    require(message_file.exists(), "Welcome email was not delivered to the fixture")
    verify_pending(read_confirmation(directory))
    print("Native welcome email and read-only confirmation passed before restart")


def fixture_password(directory):
    # The synthetic credential file is mode 0600 in the private fixture directory.
    # Reuse the exact password already included in cleanup's diagnostic redaction.
    values = (directory / "registration-redactions").read_text().splitlines()
    require(len(values) == 2 and len(values[1]) == 48, "Missing synthetic fixture credential")
    return values[1]


def assert_member_state():
    db_assert('const u=db.User.findOne({username:"registration_proof"}); assert(u && u.isOwner !== true && u.outboxTemplate==="qwerty-outbox"); assert(db.User.countDocuments({username:"registration_proof"})===1); assert(db.RegistrationConfirmation.countDocuments({})===1); const labels=db.Stream.find({parentId:u._id,templateId:"qwerty-collection"},{label:1,_id:0}).toArray().map(x=>x.label).sort(); assert(JSON.stringify(labels)===JSON.stringify(["About","Articles","Notes"]))')


def sign_in(password):
    status, headers, _ = request("POST", "/signin?next=/@me/conversations", {
        "username": USERNAME, "password": password,
    }, hx=True)
    require(status == 204, "Native member signin failed")
    jar = http.cookies.SimpleCookie()
    for value in headers.get_all("Set-Cookie", []):
        jar.load(value)
    require(bool(jar), "Native signin did not issue session")
    cookie = "; ".join(f"{key}={value.value}" for key, value in jar.items())
    status, _, _ = request("GET", "/@me/conversations", cookie=cookie)
    require(status == 200, "Native authenticated conversations page unavailable")


def complete(directory):
    token = read_confirmation(directory)
    password = fixture_password(directory)
    verify_pending(token)
    status, headers, _ = request("POST", "/register/complete", {
        "token": token, "password": password, "password2": password,
    })
    require(status == 303 and headers.get("Location") == "/signin", "Confirmation did not commit and redirect")
    require(not headers.get_all("Set-Cookie"), "Unexpected pre-signin session")
    assert_member_state()
    sign_in(password)
    print("Native confirmation, committed signup, Qwerty collections and member signin passed after restart")


def verify(directory):
    assert_member_state()
    sign_in(fixture_password(directory))
    print("Native member signin and committed registration state survived second restart")


def main():
    require(os.environ.get("QWERTY_PROVE_OWNER") == "1" and os.environ.get("QWERTY_PROVE_REGISTRATION") == "1",
            "Disposable proof flags required")
    directory = pathlib.Path(sys.argv[2])
    config = json.loads((directory / "config.json").read_text())
    domain = config["domains"][0]
    require(domain["hostname"] == "localhost" and domain["databaseName"] == "qwerty-integration"
            and domain["connectString"].startswith("mongodb://127.0.0.1:27017/"),
            "Non-disposable config refused")
    os.umask(0o077)
    if sys.argv[1] == "serve":
        serve(directory)
    elif sys.argv[1] == "begin":
        begin(directory)
    elif sys.argv[1] == "complete":
        complete(directory)
    elif sys.argv[1] == "verify":
        verify(directory)
    else:
        raise AssertionError("Unknown fixture mode")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as error:
        # Only fixed assertion messages above; never print email bodies or credentials.
        print(f"Registration proof failed: {error}", file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        print(f"Registration proof failed ({type(error).__name__})", file=sys.stderr)
        sys.exit(1)
