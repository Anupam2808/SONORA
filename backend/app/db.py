"""SQLite persistence layer using SQLAlchemy (PostgreSQL-ready schema)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import List, Optional

from sqlalchemy import Column, DateTime, Integer, String, Text, create_engine
from sqlalchemy.orm import declarative_base, sessionmaker

from .config import DATABASE_URL
from .models.schemas import AcousticMaterial, ProjectDocument

connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args, future=True)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)
Base = declarative_base()


class ProjectRecord(Base):
    __tablename__ = "projects"

    id = Column(String(64), primary_key=True, index=True)
    name = Column(String(200), nullable=False)
    preset_id = Column(String(64), nullable=True)
    schema_version = Column(String(32), nullable=False, default="1.0.0")
    data_json = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False)


class ProjectRevisionRecord(Base):
    __tablename__ = "project_revisions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(String(64), index=True, nullable=False)
    note = Column(String(256), nullable=False, default="Saved snapshot")
    data_json = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False)


class CustomMaterialRecord(Base):
    __tablename__ = "custom_materials"

    id = Column(String(64), primary_key=True, index=True)
    name = Column(String(200), nullable=False)
    category = Column(String(32), nullable=False)
    data_json = Column(Text, nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False)


def init_db() -> None:
    Base.metadata.create_all(bind=engine)


def save_project_to_db(project: ProjectDocument, note: str = "Manual save") -> ProjectDocument:
    now = datetime.now(timezone.utc)
    project.updated_at = now.isoformat()
    payload = project.model_dump_json(by_alias=True)

    with SessionLocal() as db:
        existing = db.get(ProjectRecord, project.id)
        if existing:
            existing.name = project.name
            existing.preset_id = project.preset_id
            existing.schema_version = project.schema_version
            existing.data_json = payload
            existing.updated_at = now
        else:
            db.add(
                ProjectRecord(
                    id=project.id,
                    name=project.name,
                    preset_id=project.preset_id,
                    schema_version=project.schema_version,
                    data_json=payload,
                    created_at=now,
                    updated_at=now,
                )
            )
        db.add(
            ProjectRevisionRecord(
                project_id=project.id,
                note=note,
                data_json=payload,
                created_at=now,
            )
        )
        db.commit()
    return project


def get_project_from_db(project_id: str) -> Optional[ProjectDocument]:
    with SessionLocal() as db:
        rec = db.get(ProjectRecord, project_id)
        if not rec:
            return None
        return ProjectDocument.model_validate_json(rec.data_json)


def list_projects_from_db() -> List[dict]:
    with SessionLocal() as db:
        rows = db.query(ProjectRecord).order_by(ProjectRecord.updated_at.desc()).all()
        return [
            {
                "id": r.id,
                "name": r.name,
                "preset_id": r.preset_id,
                "schema_version": r.schema_version,
                "created_at": r.created_at.isoformat(),
                "updated_at": r.updated_at.isoformat(),
            }
            for r in rows
        ]


def delete_project_from_db(project_id: str) -> bool:
    with SessionLocal() as db:
        rec = db.get(ProjectRecord, project_id)
        if not rec:
            return False
        db.query(ProjectRevisionRecord).filter(ProjectRevisionRecord.project_id == project_id).delete()
        db.delete(rec)
        db.commit()
        return True


def list_project_revisions(project_id: str) -> List[dict]:
    with SessionLocal() as db:
        rows = (
            db.query(ProjectRevisionRecord)
            .filter(ProjectRevisionRecord.project_id == project_id)
            .order_by(ProjectRevisionRecord.created_at.desc())
            .limit(30)
            .all()
        )
        return [
            {
                "id": r.id,
                "project_id": r.project_id,
                "note": r.note,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ]


def get_project_revision(revision_id: int) -> Optional[ProjectDocument]:
    with SessionLocal() as db:
        rec = db.get(ProjectRevisionRecord, revision_id)
        if not rec:
            return None
        return ProjectDocument.model_validate_json(rec.data_json)


def save_custom_material(material: AcousticMaterial) -> AcousticMaterial:
    now = datetime.now(timezone.utc)
    payload = material.model_dump_json(by_alias=True)
    with SessionLocal() as db:
        rec = db.get(CustomMaterialRecord, material.id)
        if rec:
            rec.name = material.name
            rec.category = material.category
            rec.data_json = payload
            rec.updated_at = now
        else:
            db.add(
                CustomMaterialRecord(
                    id=material.id,
                    name=material.name,
                    category=material.category,
                    data_json=payload,
                    updated_at=now,
                )
            )
        db.commit()
    return material


def list_custom_materials() -> List[AcousticMaterial]:
    with SessionLocal() as db:
        rows = db.query(CustomMaterialRecord).order_by(CustomMaterialRecord.name.asc()).all()
        return [AcousticMaterial.model_validate_json(r.data_json) for r in rows]
