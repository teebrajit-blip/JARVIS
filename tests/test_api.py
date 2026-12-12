from fastapi.testclient import TestClient

from backend.main import app


client = TestClient(app)


def test_health() -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "aeris"}


def test_chat_works_without_api_key(monkeypatch) -> None:
    monkeypatch.delenv("AERIS_API_KEY", raising=False)
    response = client.post("/api/chat", json={"message": "Hello AERIS"})
    assert response.status_code == 200
    assert response.json()["mode"] == "demo"
    assert "Hello AERIS" in response.json()["reply"]


def test_chat_rejects_empty_messages() -> None:
    response = client.post("/api/chat", json={"message": ""})
    assert response.status_code == 422
