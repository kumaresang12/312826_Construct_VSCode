"""Health check endpoint."""

from fastapi import APIRouter

router = APIRouter()


@router.get("", status_code=200)
async def health() -> dict:
    return {"status": "ok", "service": "canvas-asl"}
