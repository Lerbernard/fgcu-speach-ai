"""Security regression tests for the FastAPI backend (backend/main.py).

Skipped when the backend's dependencies are not installed (the CI test job
installs only the updater requirements). Nothing here reaches an external
service: Pinecone, Groq, the vector store and main's HTTP client are replaced
with fakes before main is imported, and answer_question is stubbed."""
import hashlib
import hmac
import importlib
import os
import sys
import time
import types

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")
pytest.importorskip("python_multipart")
pytest.importorskip("dotenv")
pytest.importorskip("pinecone")
pytest.importorskip("llama_index.core")
pytest.importorskip("llama_index.llms.groq")
pytest.importorskip("llama_index.vector_stores.pinecone")

from fastapi.testclient import TestClient  # noqa: E402

SECRET = "0123456789abcdef0123456789abcdef01234567"   # 40 characters
ADMIN_PASSWORD = "correct horse battery staple"
ORIGIN = "https://fgcu-speach-ai.vercel.app"

CALLS = []   # every request main made through its (fake) httpx client


class _FakeResponse:
    def __init__(self, status_code=200, json_data=None, content=b"", headers=None):
        self.status_code = status_code
        self._json = json_data
        self.content = content
        self.headers = headers or {}
        self.text = content.decode("latin-1") if content else ""

    def json(self):
        return self._json


class _FakeAsyncClient:
    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, url, **kwargs):
        CALLS.append(("POST", url, kwargs))
        if "elevenlabs" in url:
            return _FakeResponse(200, content=b"ID3fake", headers={"content-type": "audio/mpeg"})
        if "groq.com" in url:
            return _FakeResponse(200, json_data={"text": "when is the career expo"})
        return _FakeResponse(201)

    async def patch(self, url, **kwargs):
        CALLS.append(("PATCH", url, kwargs))
        return _FakeResponse(204)

    async def get(self, url, **kwargs):
        CALLS.append(("GET", url, kwargs))
        return _FakeResponse(200, json_data=[])


class _FakeIndex:
    def query(self, *args, **kwargs):
        raise RuntimeError("no network in tests")


class _FakePinecone:
    def __init__(self, *args, **kwargs):
        self.inference = None

    def Index(self, *args, **kwargs):
        return _FakeIndex()


@pytest.fixture(scope="module")
def main():
    mp = pytest.MonkeyPatch()
    for k in list(os.environ):
        if k.startswith("GROQ_API_KEY") or k in (
                "COHERE_API_KEY", "SUPABASE_URL", "SUPABASE_KEY", "ELEVENLABS_API_KEY",
                "PINECONE_API_KEY", "EAGLE_DEBUG", "LOG_XFF", "TRUSTED_PROXY_HOPS",
                "SESSION_RATE_PER_MIN", "IP_RATE_PER_MIN"):
            mp.delenv(k, raising=False)
    mp.setenv("SESSION_SECRET", SECRET)
    mp.setenv("REQUIRE_SESSION", "1")
    mp.setenv("ADMIN_PASSWORD", ADMIN_PASSWORD)
    mp.setenv("ALLOWED_ORIGINS", ORIGIN + ",http://localhost:3000")
    mp.setenv("PINECONE_INDEX_NAME", "test-index")

    # Keep backend/.env (real keys) out of the test process, and replace every
    # client main builds at import time.
    import dotenv
    import pinecone
    import llama_index.llms.groq as groq_mod
    import llama_index.vector_stores.pinecone as vs_mod
    from llama_index.core import VectorStoreIndex
    from llama_index.core.llms.mock import MockLLM

    class _FakeGroq(MockLLM):
        def __init__(self, *args, **kwargs):
            super().__init__()

    mp.setattr(dotenv, "load_dotenv", lambda *a, **k: False)
    mp.setattr(pinecone, "Pinecone", _FakePinecone)
    mp.setattr(groq_mod, "Groq", _FakeGroq)
    mp.setattr(vs_mod, "PineconeVectorStore", lambda *a, **k: object())
    mp.setattr(VectorStoreIndex, "from_vector_store", lambda *a, **k: object())

    sys.modules.pop("main", None)
    module = importlib.import_module("main")
    mp.setattr(module, "httpx", types.SimpleNamespace(AsyncClient=_FakeAsyncClient))
    yield module
    mp.undo()
    sys.modules.pop("main", None)


@pytest.fixture(scope="module")
def client(main):
    with TestClient(main.app) as c:
        yield c


@pytest.fixture(autouse=True)
def fresh_state(main, monkeypatch):
    for lim in (main._ip_limiter, main._session_limiter, main._bad_session_limiter,
                main._write_limiter, main._write_ip_limiter, main._admin_failures,
                main._admin_global):
        lim.clear()
    CALLS.clear()
    monkeypatch.setattr(main, "_ADMIN_FAIL_DELAY", 0)
    seen = {}

    def fake_answer(question, history=None, correct=True):
        seen["question"], seen["history"] = question, history
        return "The Career Expo is on October 6.", "English"

    async def fake_log(*args):
        seen["log"] = args

    monkeypatch.setattr(main, "answer_question", fake_answer)
    monkeypatch.setattr(main, "_correct_typos", lambda q: q)
    monkeypatch.setattr(main, "log_interaction", fake_log)
    return seen


def token(exp=None, secret=SECRET):
    exp = str(int(time.time()) + 3600 if exp is None else exp)
    return exp + "." + hmac.new(secret.encode(), exp.encode(), hashlib.sha256).hexdigest()


def sig_for(text):
    return hmac.new(SECRET.encode(), ("speak:" + text).encode(), hashlib.sha256).hexdigest()


def ask(client, body=None, tok=None, **kw):
    headers = {"X-Session": tok if tok is not None else token()}
    headers.update(kw.pop("headers", {}))
    return client.post("/ask", json=body if body is not None else {"question": "When is the expo?"},
                       headers=headers, **kw)


# --- surface ------------------------------------------------------------------

def test_api_docs_are_disabled(client):
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404


def test_backend_verify_endpoint_is_gone(client):
    r = client.post("/verify", json={"token": "x"})
    assert r.status_code in (404, 405)
    assert "session" not in r.text


def test_security_headers_on_every_response(client):
    for r in (client.get("/health"), client.post("/ask", json={"question": "hi"})):
        assert r.headers["x-content-type-options"] == "nosniff"
        assert r.headers["x-frame-options"] == "DENY"
        assert r.headers["referrer-policy"] == "no-referrer"
        assert r.headers["content-security-policy"] == "default-src 'none'; frame-ancestors 'none'"
        assert r.headers["cache-control"] == "no-store"


def test_cors_rejects_unknown_origin(client):
    r = client.options("/ask", headers={"Origin": "https://evil.example",
                                        "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in r.headers


def test_cors_allows_configured_origin_without_wildcards(client):
    r = client.options("/ask", headers={"Origin": ORIGIN,
                                        "Access-Control-Request-Method": "POST",
                                        "Access-Control-Request-Headers": "content-type,x-session"})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert "*" not in r.headers.get("access-control-allow-methods", "")
    assert "*" not in r.headers.get("access-control-allow-headers", "")
    allowed = {h.strip().lower() for h in r.headers["access-control-allow-headers"].split(",")}
    # Starlette always adds the CORS-safelisted request headers.
    assert allowed - {"accept", "accept-language", "content-language"} == {
        "content-type", "x-session", "authorization"}
    assert {m.strip() for m in r.headers["access-control-allow-methods"].split(",")} == {"GET", "POST", "OPTIONS"}
    assert r.headers["access-control-max-age"] == "600"
    assert "access-control-expose-headers" not in r.headers


def test_startup_refuses_missing_or_short_secret(main, monkeypatch):
    monkeypatch.setattr(main, "REQUIRE_SESSION", True)
    for bad in ("", "dev-only-change-me", "x" * 31):
        monkeypatch.setattr(main, "SESSION_SECRET", bad)
        with pytest.raises(RuntimeError):
            main._check_config()
    # The real startup hook refuses too (import alone does not, so the CLI chat works).
    with pytest.raises(RuntimeError):
        with TestClient(main.app):
            pass
    monkeypatch.setattr(main, "REQUIRE_SESSION", False)
    main._check_config()   # local dev mode starts without a secret


def test_413_still_carries_cors_headers(client):
    r = client.post("/ask", content=b"x" * (200 * 1024),
                    headers={"Origin": ORIGIN, "Content-Type": "application/json", "X-Session": token()})
    assert r.status_code == 413
    assert r.headers["access-control-allow-origin"] == ORIGIN


# --- sessions -------------------------------------------------------------------

def test_ask_requires_a_session(client):
    assert client.post("/ask", json={"question": "hi"}).status_code == 401
    assert ask(client, tok="garbage").status_code == 401
    assert ask(client, tok=token(secret="dev-only-change-me")).status_code == 401
    assert ask(client, tok=token(exp=int(time.time()) - 5)).status_code == 401


def test_forged_far_future_token_is_rejected(client):
    assert ask(client, tok=token(exp=9999999999)).status_code == 401
    assert ask(client, tok=token(exp=int(time.time()) + 3 * 3600)).status_code == 401


def test_non_ascii_session_header_is_401_not_500(client):
    exp = str(int(time.time()) + 3600)
    for raw in ((exp + ".").encode() + "é".encode("latin-1") * 64,
                (exp + ".").encode() + "é".encode("utf-8") * 32,
                "é.é".encode("utf-8")):
        r = client.post("/ask", json={"question": "hi"}, headers={"X-Session": raw})
        assert r.status_code == 401


def test_ask_with_session_returns_answer_and_valid_speak_sig(client):
    r = ask(client)
    assert r.status_code == 200
    data = r.json()
    assert data["answer"] == "The Career Expo is on October 6."
    assert data["language"] == "English"
    assert hmac.compare_digest(data["speak_sig"], sig_for(data["answer"]))


def test_ask_failure_text_still_carries_a_valid_sig(client, main, monkeypatch):
    calls = []

    def boom(*args, **kwargs):
        calls.append(1)
        raise ValueError("prompt too long")

    monkeypatch.setattr(main, "answer_question", boom)
    data = ask(client).json()
    assert data["answer"] == main._ERROR_TEXT["English"]
    assert hmac.compare_digest(data["speak_sig"], sig_for(data["answer"]))
    assert len(calls) == 1   # a per-request error is not retried


def test_all_five_endpoints_require_a_session(client):
    files = {"audio": ("q.webm", b"x" * 100, "audio/webm")}
    assert client.post("/transcribe", files=files).status_code == 401
    assert client.post("/speak", json={"text": "hi", "sig": sig_for("hi")}).status_code == 401
    assert client.post("/report", json={"description": "broken"}).status_code == 401
    assert client.post("/feedback", json={"message_id": "abc-123", "rating": 1}).status_code == 401


def test_per_session_rate_limit(client):
    tok = token()
    for _ in range(30):
        assert ask(client, tok=tok).status_code == 200
    assert ask(client, tok=tok).status_code == 429
    # A different session behind the same IP still gets through.
    assert ask(client, tok=token(exp=int(time.time()) + 3500)).status_code == 200


def test_invalid_sessions_do_not_spend_the_shared_ip_budget(client, main, monkeypatch):
    monkeypatch.setattr(main, "_ip_limiter", main._SlidingWindowLimiter(5, 60))
    nat = {"X-Forwarded-For": "5.5.5.5"}
    for _ in range(20):
        assert ask(client, tok="junk", headers=nat).status_code == 401
    assert client.post("/ask", json={"question": "hi"}, headers=nat).status_code == 401
    assert ask(client, headers=nat).status_code == 200


def test_invalid_session_flood_only_throttles_itself(client, main, monkeypatch):
    monkeypatch.setattr(main, "_bad_session_limiter", main._SlidingWindowLimiter(3, 60))
    nat = {"X-Forwarded-For": "5.5.5.5"}
    codes = [ask(client, tok="junk", headers=nat).status_code for _ in range(5)]
    assert codes == [401, 401, 401, 429, 429]
    assert ask(client, headers=nat).status_code == 200


def _req(xff, peer="10.1.1.1"):
    return types.SimpleNamespace(headers={"x-forwarded-for": xff} if xff else {},
                                 client=types.SimpleNamespace(host=peer))


def test_xff_uses_trusted_hop_not_client_supplied_entry(main):
    assert main._client_ip(_req("6.6.6.6, 10.0.0.1, 203.0.113.9")) == "203.0.113.9"
    assert main._client_ip(_req("")) == "10.1.1.1"


def test_xff_skips_internal_proxy_hops(main, monkeypatch):
    assert main._client_ip(_req("spoof, 203.0.113.9, 10.0.0.5")) == "203.0.113.9"
    assert main._client_ip(_req("1.2.3.4, 203.0.113.9, 192.168.1.2, 172.16.0.9")) == "203.0.113.9"
    assert main._client_ip(_req("2001:db8::7, fd00::1")) == "2001:db8::7"
    # At most two internal hops are skipped; then the peer is used, never the
    # client-written left-most entries.
    assert main._client_ip(_req("6.6.6.6, 10.0.0.1, 10.0.0.2, 10.0.0.3")) == "10.1.1.1"
    assert main._client_ip(_req("6.6.6.6, unknown")) == "10.1.1.1"
    monkeypatch.setattr(main, "TRUSTED_PROXY_HOPS", 2)
    assert main._client_ip(_req("6.6.6.6, 203.0.113.9, 198.51.100.1")) == "203.0.113.9"
    monkeypatch.setattr(main, "TRUSTED_PROXY_HOPS", 0)
    assert main._client_ip(_req("203.0.113.9")) == "10.1.1.1"


def test_ipv6_clients_are_grouped_by_64(main):
    assert main._ip_bucket("2001:db8:1:2::1") == main._ip_bucket("2001:db8:1:2:ffff::9") == "2001:db8:1:2::/64"
    assert main._ip_bucket("2001:db8:1:3::1") != main._ip_bucket("2001:db8:1:2::1")
    assert main._ip_bucket("203.0.113.9") == "203.0.113.9"
    # IPv4-mapped IPv6 is an IPv4 client, not one shared ::/64 bucket.
    assert main._ip_bucket("::ffff:203.0.113.9") == "203.0.113.9"
    assert main._ip_bucket("::ffff:1.2.3.4") != main._ip_bucket("::ffff:8.8.8.8")
    assert main._ip_bucket("testclient") == "testclient"


def test_limiter_memory_is_bounded(main):
    lim = main._SlidingWindowLimiter(5, 60, max_keys=100)
    for i in range(1000):
        lim.hit(f"k{i}")
    assert len(lim._hits) <= 100
    assert not lim.blocked("never-seen")
    assert "never-seen" not in lim._hits


# --- input validation -----------------------------------------------------------

def test_oversized_body_is_413(client):
    big = {"question": "hi", "history": [{"question": "q", "answer": "a" * 200_000}]}
    assert ask(client, body=big).status_code == 413


def test_oversized_streamed_body_without_content_length_is_413(client):
    def chunks():
        yield b'{"question": "hi", "pad": "'
        for _ in range(20):
            yield b"a" * 10_000
        yield b'"}'

    r = client.post("/ask", content=chunks(),
                    headers={"X-Session": token(), "Content-Type": "application/json"})
    assert r.status_code == 413


def test_junk_types_never_500(client, fresh_state):
    junk_history = ([1, "x", None, [], {"question": 5}, {"answer": {"a": 1}}]
                    + [{"question": f"q{i}", "answer": "a" * 9000, "id": i, "rating": 1}
                       for i in range(10)])
    r = ask(client, body={"question": "  When is the expo?  ", "history": junk_history,
                          "client_id": 123, "message_id": "bad id!&x=1", "platform": 5,
                          "browser": ["x"], "mode": {"v": 1}})
    assert r.status_code == 200
    hist = fresh_state["history"]
    assert len(hist) == 6
    assert all(set(h) == {"question", "answer"} for h in hist)
    assert [h["question"] for h in hist] == [f"q{i}" for i in range(4, 10)]
    assert all(len(h["answer"]) == 4000 for h in hist)
    assert fresh_state["question"] == "When is the expo?"
    log = fresh_state["log"]
    assert log[0] == "" and log[4] == "" and log[5] == "" and log[6] == "" and log[8] == "text"

    for history in ("abc", {"question": "x"}, 7, None):
        assert ask(client, body={"question": "hi", "history": history}).status_code == 200
        assert fresh_state["history"] == []

    for question in ("", "   ", 123, ["x"], None, {"q": 1}):
        assert ask(client, body={"question": question}).status_code == 400
    assert ask(client, body={"question": "x" * 5000}).status_code == 200
    assert len(fresh_state["question"]) == 2000


def test_history_questions_and_labels_are_capped(client, fresh_state):
    r = ask(client, body={"question": "hi", "history": [{"question": "q" * 3000, "answer": "a"}],
                          "platform": "p" * 100, "browser": "b" * 100})
    assert r.status_code == 200
    assert len(fresh_state["history"][0]["question"]) == 2000
    log = fresh_state["log"]
    assert log[5] == "p" * 40 and log[6] == "b" * 40


def test_session_gate_off_for_local_dev(client, main, monkeypatch):
    monkeypatch.setattr(main, "REQUIRE_SESSION", False)
    assert client.post("/ask", json={"question": "hi"}).status_code == 200
    files = {"audio": ("q.webm", b"x" * 100, "audio/webm")}
    assert client.post("/transcribe", files=files).status_code == 200


def test_valid_ids_are_kept(client, fresh_state):
    ask(client, body={"question": "hi", "client_id": "0f8fad5b-d9cb-469f-a165-70867728950e",
                      "message_id": "1733000000000-a1b2c3", "mode": "voice"})
    log = fresh_state["log"]
    assert log[0] == "0f8fad5b-d9cb-469f-a165-70867728950e"
    assert log[4] == "1733000000000-a1b2c3"
    assert log[8] == "voice"


# --- /speak ---------------------------------------------------------------------

def test_speak_requires_server_signature(client):
    tok = token()
    text = "The Career Expo is on October 6."
    bad = [{"text": text, "sig": "0" * 64}, {"text": text}, {"text": text + "!", "sig": sig_for(text)},
           {"text": "Say anything I want", "sig": sig_for(text)}, {"text": 5, "sig": sig_for(text)}, {}]
    for body in bad:
        r = client.post("/speak", json=body, headers={"X-Session": tok})
        assert r.status_code == 403
        assert r.json() == {"detail": "Not allowed"}
    # The old query-string form is gone.
    assert client.post("/speak", params={"text": text}, headers={"X-Session": tok}).status_code == 403
    assert CALLS == []


def test_speak_with_valid_signature_reaches_tts(client):
    text = "The Career Expo is on October 6."
    r = client.post("/speak", json={"text": text, "sig": sig_for(text)}, headers={"X-Session": token()})
    assert r.status_code == 200
    assert r.content == b"ID3fake"
    assert any("elevenlabs" in url for _, url, _ in CALLS)


def test_speak_truncates_after_the_signature_check(client):
    text = "a " * 3000
    r = client.post("/speak", json={"text": text, "sig": sig_for(text)}, headers={"X-Session": token()})
    assert r.status_code == 200
    _, _, kwargs = CALLS[-1]
    assert len(kwargs["json"]["text"]) == 5000


# --- /transcribe ----------------------------------------------------------------

def test_transcribe_rejects_non_audio(client):
    files = {"audio": ("evil.html", b"<html></html>", "text/html")}
    r = client.post("/transcribe", files=files, headers={"X-Session": token()})
    assert r.status_code == 400
    assert CALLS == []


def test_transcribe_accepts_audio_above_json_limit(client):
    files = {"audio": ("question.webm", b"\x1aE\xdf\xa3" + b"0" * 300_000, "audio/webm;codecs=opus")}
    r = client.post("/transcribe", files=files, data={"language": "Klingon"},
                    headers={"X-Session": token()})
    assert r.status_code == 200
    assert r.json() == {"text": "when is the career expo"}
    _, _, kwargs = CALLS[-1]
    assert "language" not in kwargs["data"]
    assert kwargs["files"]["file"][0] == "audio.webm"


def test_transcribe_caps_uploads_at_10_mb(client):
    files = {"audio": ("q.webm", b"0" * (10 * 1024 * 1024 + 1), "audio/webm")}
    r = client.post("/transcribe", files=files, headers={"X-Session": token()})
    assert r.status_code == 413
    assert CALLS == []


def test_unauthenticated_upload_is_rejected_before_the_body_is_read(client, main):
    import asyncio

    app_calls, reads, sent = [], [], []

    async def inner(scope, receive, send):
        app_calls.append(1)

    async def receive():
        reads.append(1)
        return {"type": "http.request", "body": b"0" * 1024, "more_body": True}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/transcribe", "query_string": b"",
             "client": ("203.0.113.5", 4000),
             "headers": [(b"content-type", b"multipart/form-data; boundary=x"),
                         (b"content-length", str(5 * 1024 * 1024).encode()),
                         (b"x-session", b"junk")]}
    asyncio.run(main._BodySizeLimitMiddleware(inner)(scope, receive, send))
    assert app_calls == [] and reads == []
    assert sent[0]["status"] == 401
    assert sent[1]["body"] == b'{"detail": "Bot check required"}'

    # Through the full stack: 401 for a 5 MB upload, with CORS headers so the
    # frontend can read it and re-run the bot check.
    files = {"audio": ("q.webm", b"0" * (5 * 1024 * 1024), "audio/webm")}
    r = client.post("/transcribe", files=files, headers={"Origin": ORIGIN})
    assert r.status_code == 401
    assert r.json() == {"detail": "Bot check required"}
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert CALLS == []


def test_transcribe_hides_upstream_error_text(client, main, monkeypatch):
    class _Failing(_FakeAsyncClient):
        async def post(self, url, **kwargs):
            return _FakeResponse(429, content=b"Rate limit reached for org_secret123")

    monkeypatch.setattr(main, "httpx", types.SimpleNamespace(AsyncClient=_Failing))
    files = {"audio": ("q.webm", b"x" * 100, "audio/webm")}
    r = client.post("/transcribe", files=files, headers={"X-Session": token()})
    assert r.json() == {"text": "", "error": "transcription failed"}


# --- /feedback and /report --------------------------------------------------------

def test_feedback_rejects_bad_message_id_and_rating(client):
    tok = token()
    for body in ({"message_id": "x&client_id=eq.abc", "rating": 1},
                 {"message_id": "a#b", "rating": 1},
                 {"message_id": 123, "rating": 1},
                 {"message_id": "x" * 65, "rating": 1},
                 {"message_id": "abc-123", "rating": True},
                 {"message_id": "abc-123", "rating": 1.0},
                 {"message_id": "abc-123", "rating": 2},
                 {"message_id": "abc-123"}):
        assert client.post("/feedback", json=body, headers={"X-Session": tok}).status_code == 400


def test_feedback_passes_filter_as_param(client, main, monkeypatch):
    monkeypatch.setattr(main, "SUPABASE_URL", "https://supabase.invalid")
    monkeypatch.setattr(main, "SUPABASE_KEY", "test-key")
    r = client.post("/feedback", json={"message_id": "abc-123", "rating": -1},
                    headers={"X-Session": token()})
    assert r.status_code == 200
    method, url, kwargs = CALLS[-1]
    assert method == "PATCH" and "?" not in url
    assert kwargs["params"] == {"message_id": "eq.abc-123"}


def test_report_validates_types_and_is_rate_limited(client):
    tok = token()
    assert client.post("/report", json={"description": 123}, headers={"X-Session": tok}).status_code == 400
    assert client.post("/report", json={"description": "x", "platform": 5, "client_id": []},
                       headers={"X-Session": tok}).status_code == 200
    codes = [client.post("/report", json={"description": "x"}, headers={"X-Session": tok}).status_code
             for _ in range(12)]
    assert 429 in codes


def test_write_limit_is_per_session_not_per_shared_ip(client):
    nat = {"X-Forwarded-For": "5.5.5.5"}
    first = {"X-Session": token(), **nat}
    codes = [client.post("/feedback", json={"message_id": "abc-123", "rating": 1}, headers=first).status_code
             for _ in range(11)]
    assert codes[:10] == [200] * 10 and codes[10] == 429
    # Another student behind the same address can still vote.
    other = {"X-Session": token(exp=int(time.time()) + 3500), **nat}
    assert client.post("/feedback", json={"message_id": "abc-123", "rating": -1}, headers=other).status_code == 200


def test_report_description_is_truncated(client, main, monkeypatch):
    monkeypatch.setattr(main, "SUPABASE_URL", "https://supabase.invalid")
    monkeypatch.setattr(main, "SUPABASE_KEY", "test-key")
    r = client.post("/report", json={"description": "d" * 5000}, headers={"X-Session": token()})
    assert r.status_code == 200
    _, _, kwargs = CALLS[-1]
    assert len(kwargs["json"]["description"]) == 4000


# --- admin ------------------------------------------------------------------------

def test_admin_logs_rejects_password_in_body(client):
    r = client.post("/admin/logs", json={"password": ADMIN_PASSWORD})
    assert r.status_code == 401
    assert client.post("/admin/issues", json={"password": ADMIN_PASSWORD}).status_code == 401


def test_admin_login_token_flow(client):
    r = client.post("/admin/login", json={"password": ADMIN_PASSWORD})
    assert r.status_code == 200
    data = r.json()
    assert data["expires_in"] == 1800 and data["token"].startswith("adm.")
    auth = {"Authorization": "Bearer " + data["token"]}
    assert client.post("/admin/logs", json={"limit": 5}, headers=auth).status_code == 200
    assert client.post("/admin/issues", json={}, headers=auth).status_code == 200
    # A session token or a tampered admin token is not an admin token.
    assert client.post("/admin/logs", headers={"Authorization": "Bearer " + token()}).status_code == 401
    tampered = data["token"][:-1] + ("1" if data["token"][-1] == "0" else "0")
    assert client.post("/admin/logs", headers={"Authorization": "Bearer " + tampered}).status_code == 401
    assert client.post("/admin/logs", headers={"Authorization": "Bearer adm.9999999999.ab"}).status_code == 401


def test_admin_token_revoked_when_password_changes(client, main, monkeypatch):
    tok = client.post("/admin/login", json={"password": ADMIN_PASSWORD}).json()["token"]
    monkeypatch.setattr(main, "ADMIN_PASSWORD", "a brand new password")
    assert client.post("/admin/logs", headers={"Authorization": "Bearer " + tok}).status_code == 401


def test_admin_login_lockout_after_five_failures(client):
    ip = {"X-Forwarded-For": "198.51.100.7"}
    for _ in range(5):
        assert client.post("/admin/login", json={"password": "guess"}, headers=ip).status_code == 401
    assert client.post("/admin/login", json={"password": "guess"}, headers=ip).status_code == 429
    # Locked even with the right password, and a spoofed left-most XFF entry
    # does not escape the lockout.
    assert client.post("/admin/login", json={"password": ADMIN_PASSWORD}, headers=ip).status_code == 429
    spoof = {"X-Forwarded-For": "1.2.3.4, 198.51.100.7"}
    assert client.post("/admin/login", json={"password": ADMIN_PASSWORD}, headers=spoof).status_code == 429
    # Another IP is unaffected; non-string and non-ASCII passwords are a plain 401.
    other = {"X-Forwarded-For": "198.51.100.8"}
    assert client.post("/admin/login", json={"password": 123}, headers=other).status_code == 401
    assert client.post("/admin/login", json={"password": "pässwörd"}, headers=other).status_code == 401


def test_admin_lockout_groups_an_ipv6_64(client):
    for i in range(5):
        r = client.post("/admin/login", json={"password": "guess"},
                        headers={"X-Forwarded-For": f"2001:db8::{i:x}"})
        assert r.status_code == 401
    rotated = {"X-Forwarded-For": "2001:db8::ffff:1"}
    assert client.post("/admin/login", json={"password": "guess"}, headers=rotated).status_code == 429
    other_net = {"X-Forwarded-For": "2001:db8:0:1::1"}
    assert client.post("/admin/login", json={"password": ADMIN_PASSWORD}, headers=other_net).status_code == 200


def test_admin_global_cap_stops_address_rotation(client, capsys):
    for i in range(30):
        r = client.post("/admin/login", json={"password": "guess"},
                        headers={"X-Forwarded-For": f"198.51.100.{i + 1}"})
        assert r.status_code == 401
    fresh = {"X-Forwarded-For": "203.0.113.200"}
    assert client.post("/admin/login", json={"password": "guess"}, headers=fresh).status_code == 429
    assert client.post("/admin/login", json={"password": ADMIN_PASSWORD}, headers=fresh).status_code == 429
    assert "GLOBAL LOCKOUT" in capsys.readouterr().out


def test_admin_token_expiry_is_capped(client, main):
    def admin_token(exp):
        exp = str(exp)
        key = (SECRET + "|admin|" + ADMIN_PASSWORD).encode()
        return "adm." + exp + "." + hmac.new(key, exp.encode(), hashlib.sha256).hexdigest()

    now = int(time.time())
    ok = {"Authorization": "Bearer " + admin_token(now + 1800)}
    assert client.post("/admin/logs", headers=ok).status_code == 200
    far = {"Authorization": "Bearer " + admin_token(now + 1800 + 120)}
    assert client.post("/admin/logs", headers=far).status_code == 401
    expired = {"Authorization": "Bearer " + admin_token(now - 1)}
    assert client.post("/admin/logs", headers=expired).status_code == 401


# --- model fallback -------------------------------------------------------------

def test_only_model_gone_errors_demote_the_primary(main):
    class E(Exception):
        def __init__(self, code, msg=""):
            super().__init__(msg)
            self.status_code = code

    assert main._is_model_gone(E(404))
    assert main._is_model_gone(E(400, "model_decommissioned"))
    assert main._is_model_gone(E(None, "The model `x` does not exist (model_not_found)"))
    assert not main._is_model_gone(E(400, "bad request"))
    assert not main._is_model_gone(E(413, "Request too large"))
    assert not main._is_model_gone(ValueError("Calculated available context size -5 was not non-negative"))


def test_admin_limit_never_500s_on_huge_numbers(main):
    assert main._admin_limit({"limit": float("inf")}, 3000, 10000) == 3000
    assert main._admin_limit({"limit": 10**12}, 3000, 10000) == 10000
