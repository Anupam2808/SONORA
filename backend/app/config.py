"""Application configuration and local storage paths for SONORA."""

from pathlib import Path
import os

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("SONORA_DATA_DIR", BASE_DIR / "data"))
ASSETS_DIR = DATA_DIR / "audio_assets"
DB_PATH = DATA_DIR / "sonora.db"
DATABASE_URL = os.environ.get("SONORA_DATABASE_URL", f"sqlite:///{DB_PATH.as_posix()}")

DATA_DIR.mkdir(parents=True, exist_ok=True)
ASSETS_DIR.mkdir(parents=True, exist_ok=True)

OCTAVE_BANDS_HZ = [125, 250, 500, 1000, 2000, 4000, 8000]
DEFAULT_SAMPLE_RATE = 44100
