from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

TipoLlave = Literal["nequi", "daviplata", "breb", "llave"]


class GuardarLlaveRequest(BaseModel):
    tipo: TipoLlave
    valor: str = Field(..., min_length=3, max_length=80)
    titular: Optional[str] = Field(None, max_length=120, description="A nombre de quién aparece la cuenta")
    metodo: str = Field(..., min_length=2, max_length=50, description="Medio de pago con el que se muestra al cobrar")
    orden: int = Field(0, ge=0, le=99)
    activa: bool = True

    @field_validator("titular")
    @classmethod
    def _titular(cls, v: Optional[str]) -> Optional[str]:
        return " ".join(v.split()) or None if v else None


class LlavePagoDto(BaseModel):
    id: UUID
    tipo: str
    valor: str
    titular: Optional[str] = None
    metodo: str
    orden: int
    activa: bool
    qr_url: Optional[str] = None


class LlavesPortalDto(BaseModel):
    gimnasio_nombre: str
    llaves: List[LlavePagoDto]
