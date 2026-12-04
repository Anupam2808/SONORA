"""SONORA FastAPI backend entry point."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api import materials, presets, projects, simulate
from .db import init_db


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="SONORA Acoustic Engineering API",
    version="1.0.0",
    description="Physics-based room acoustics, RIR convolution, and measurement analysis backend for SONORA.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(projects.router)
app.include_router(materials.router)
app.include_router(presets.router)
app.include_router(simulate.router)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "service": "sonora-acoustics-backend"}
