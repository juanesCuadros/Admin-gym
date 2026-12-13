from datetime import date, datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class PermisoRequerido(BaseModel):
    submodulo: str
    accion: str


class AlertaDto(BaseModel):
    clave: str
    tipo: str
    severidad: str  # info | aviso | critica
    titulo: str
    detalle: str
    entidad: str
    entidad_id: Optional[str] = None
    fecha_referencia: Optional[date] = None
    dias: Optional[int] = None
    datos: Dict[str, Any] = Field(default_factory=dict)
    permiso_requerido: PermisoRequerido
    atendida: bool = False
    atendida_en: Optional[datetime] = None
    atendida_por: Optional[str] = None


class AlertasResponse(BaseModel):
    generado_en: datetime
    total: int
    por_tipo: Dict[str, int]
    items: List[AlertaDto]


class AtenderAlertaRequest(BaseModel):
    clave: str = Field(..., min_length=3, max_length=200)
    nota: Optional[str] = Field(None, max_length=500)
