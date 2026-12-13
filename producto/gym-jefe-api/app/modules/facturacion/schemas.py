import re
from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator

TipoDocumento = Literal["CC", "CE", "TI", "PAS", "PPT", "RC", "NIT"]
Tarifa = Optional[Literal["19", "5", "excluido"]]


class ClienteFacturaDto(BaseModel):
    """Comprador de la factura. Se piden sus datos cuando el cliente la pide (decisión 1)."""
    tipo_documento: TipoDocumento
    documento: str = Field(..., min_length=3, max_length=20)
    dv: Optional[str] = Field(None, max_length=1)
    nombre: str = Field(..., min_length=2, max_length=150)
    correo: Optional[EmailStr] = None
    telefono: Optional[str] = Field(None, max_length=20)
    direccion: Optional[str] = Field(None, max_length=150)

    @field_validator("documento")
    @classmethod
    def _documento(cls, v: str) -> str:
        v = v.strip().replace(".", "").replace(" ", "")
        if not re.fullmatch(r"[A-Za-z0-9]+", v):
            raise ValueError("El documento solo puede tener letras y números, sin puntos ni guiones.")
        return v

    @field_validator("nombre")
    @classmethod
    def _nombre(cls, v: str) -> str:
        v = " ".join(v.split())
        if len(v) < 2:
            raise ValueError("Escribe el nombre o la razón social.")
        return v

    @field_validator("telefono", "direccion", "dv")
    @classmethod
    def _opcional(cls, v: Optional[str]) -> Optional[str]:
        return v.strip() or None if isinstance(v, str) else v

    @model_validator(mode="after")
    def _reglas(self):
        if self.tipo_documento in ("CC", "TI", "NIT", "RC") and not self.documento.isdigit():
            raise ValueError("Ese tipo de documento solo admite números.")
        if self.dv is not None:
            if self.tipo_documento != "NIT":
                raise ValueError("El dígito de verificación solo aplica al NIT.")
            if not self.dv.isdigit():
                raise ValueError("El dígito de verificación es un número.")
        return self


class SolicitudFacturaDto(BaseModel):
    """Campo `factura` de un cobro: solo va cuando el cliente pide la factura electrónica."""
    cliente: Optional[ClienteFacturaDto] = Field(
        None, description="Datos del comprador. Sin ellos se usan los del deportista del cobro."
    )


class FacturaResumenDto(BaseModel):
    id: UUID
    estado: str
    numero: Optional[str] = None
    cufe: Optional[str] = None
    qr_url: Optional[str] = None
    public_url: Optional[str] = None
    motivo: Optional[str] = None
    observaciones_dian: Optional[str] = None
    venta_id: Optional[UUID] = None
    pago_membresia_id: Optional[UUID] = None
    total: int
    created_at: datetime


class NotaCreditoDto(BaseModel):
    id: UUID
    estado: str
    numero: Optional[str] = None
    cufe: Optional[str] = None
    qr_url: Optional[str] = None
    motivo: Optional[str] = None
    motivo_anulacion: str
    total: int
    intentos: int
    created_at: datetime


class FacturaDetalleDto(FacturaResumenDto):
    cliente: Dict[str, Any]
    items: List[Dict[str, Any]]
    pagos: List[Dict[str, Any]]
    intentos: int
    ultimo_intento_en: Optional[datetime] = None
    aceptada_en: Optional[datetime] = None
    origen: str
    solicitada_por_nombre: Optional[str] = None
    nota_credito: Optional[NotaCreditoDto] = None


class FacturaListaItemDto(FacturaResumenDto):
    cliente_nombre: str
    cliente_documento: str
    intentos: int
    nota_credito_estado: Optional[str] = None


class FacturasPaginadasDto(BaseModel):
    items: List[FacturaListaItemDto]
    total: int


class FaltanteDto(BaseModel):
    codigo: str
    mensaje: str


class EstadoFacturacionDto(BaseModel):
    """Lo que el gimnasio ve de su facturación. Nunca incluye credenciales."""
    activa: bool
    habilitada: bool
    ambiente: str
    nit: Optional[str] = None
    razon_social: Optional[str] = None
    rango_prefijo: Optional[str] = None
    resolucion_vence: Optional[date] = None
    impuestos: Dict[str, Optional[str]]
    medios_dian: Dict[str, str]
    metodos_pago: List[str]
    faltantes: List[FaltanteDto]
    tipos_sin_iva: List[str]
    codigos_medio: Dict[str, str]
    version: int


class ActualizarFacturacionGymRequest(BaseModel):
    version: int = Field(..., ge=0, description="Versión vista (0 si todavía no hay configuración)")
    impuestos: Dict[Literal["membresia", "pase", "producto"], Tarifa]
    medios_dian: Dict[str, str]

    @field_validator("medios_dian")
    @classmethod
    def _medios(cls, v: Dict[str, str]) -> Dict[str, str]:
        from app.modules.facturacion.mapeo import CODIGOS_MEDIO_DIAN

        limpio = {}
        for metodo, codigo in v.items():
            if codigo not in CODIGOS_MEDIO_DIAN:
                raise ValueError(f"'{codigo}' no es un código DIAN de medio de pago.")
            limpio[metodo.strip().lower()] = codigo
        return limpio


class FacturarDespuesRequest(BaseModel):
    venta_id: Optional[UUID] = None
    pago_membresia_id: Optional[UUID] = None
    cliente: ClienteFacturaDto

    @model_validator(mode="after")
    def _un_cobro(self):
        if (self.venta_id is None) == (self.pago_membresia_id is None):
            raise ValueError("Indica la venta o el pago de membresía a facturar (solo uno).")
        return self


class CorregirClienteRequest(BaseModel):
    cliente: ClienteFacturaDto
