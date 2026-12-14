"""
Bandeja "Por revisar": lo que una estación registró y el servidor marcó para que el Jefe lo mire.

Mismo vocabulario que la revisión de turnos (061): `pendiente_revision` → `revisado`, una sola vez,
con nota. Se resuelve solo en la web, solo el Jefe (E-31). Qué puede hacer según lo marcado
(PLAN-LINEA-ESCRITORIO-2026-12 §2.3, aprobado por Juan el 2-dic):

- Sin dinero (ingresos, sesiones, huellas): solo "visto".
- Venta o pago de membresía: "aplicar" (queda como lo registró la estación), "anular" (con devolución,
  usando la misma anulación de la web: reverso en el turno abierto del Jefe, P-11) y, para ciertos motivos,
  "ajustar":
    · FECHA_RENOVACION_DISTINTA  → dejar la fecha que calculó la estación.
    · MEMBRESIA_YA_EXISTIA / MEMBRESIA_CANCELADA → pasar los días pagados a la membresía vigente del cliente.
- Turnos y egresos: solo "aplicar" (un turno no se anula y un egreso de caja no tiene anulación).
"""
import json
from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditService
from app.core.timezone import LOCAL_TZ
from app.modules.caja.schemas import AnularPagoMembresiaRequest, AnularVentaRequest
from app.modules.caja.reglas import calcular_vencimiento_renovacion_c2
from app.modules.caja.service import CajaService

# Entidades sin dinero: su única resolución es "visto".
_SIN_DINERO = {"checkins", "staff", "estaciones", "huellas"}
# Cobros: se aplican, se anulan con devolución y, según el motivo, se ajustan.
_COBROS = {"ventas", "pagos_membresia"}
_AJUSTE_FECHA = {"FECHA_RENOVACION_DISTINTA"}
_AJUSTE_MOVER = {"MEMBRESIA_YA_EXISTIA", "MEMBRESIA_CANCELADA"}

Resolucion = Literal["visto", "aplicar", "ajustar", "anular"]
TipoAjuste = Literal["fecha_estacion", "mover_a_membresia"]


class RevisionDto(BaseModel):
    id: UUID
    entidad: str
    entidad_id: Optional[str] = None
    tipo_operacion: str
    motivo_codigo: str
    motivo: str
    detalle: Dict[str, Any]
    estacion_nombre: str
    registrado_por_nombre: Optional[str] = None
    ocurrida_en: datetime
    recibida_en: datetime
    estado_revision: Literal["pendiente_revision", "revisado"]
    # Qué puede hacer el Jefe con esta revisión mientras está pendiente.
    resoluciones_posibles: List[str]
    # Si "ajustar" es posible, de qué forma.
    ajustes_posibles: List[str] = []
    resolucion: Optional[str] = None
    ajuste: Optional[Dict[str, Any]] = None
    revisado_por_nombre: Optional[str] = None
    revisado_en: Optional[datetime] = None
    nota_revision: Optional[str] = None


class ListadoRevisionesResponse(BaseModel):
    total: int
    pendientes: int
    items: List[RevisionDto]


class AjusteRequest(BaseModel):
    tipo: TipoAjuste
    membresia_destino_id: Optional[UUID] = Field(None, description="Para 'mover_a_membresia': la membresía que recibe los días")


class RevisarRequest(BaseModel):
    resolucion: Resolucion
    nota: str = Field(..., min_length=4, max_length=500, description="Nota obligatoria de quien revisa")
    ajuste: Optional[AjusteRequest] = None
    # Al anular una venta en efectivo u otro medio (no mixto): por dónde se devuelve. Por defecto, el mismo medio.
    tipo_medio_reembolso: Optional[Literal["efectivo", "otro"]] = None


class MembresiaDestinoDto(BaseModel):
    id: UUID
    plan_nombre: str
    fecha_inicio: date
    fecha_vencimiento: date


_SELECT = """
    SELECT r.id, r.entidad, r.entidad_id, o.tipo AS tipo_operacion, r.motivo_codigo, r.motivo, r.detalle,
           e.nombre AS estacion_nombre, s.nombre AS registrado_por_nombre, o.ocurrida_en, o.recibida_en,
           r.estado_revision, r.resolucion, r.ajuste, j.nombre AS revisado_por_nombre, r.revisado_en, r.nota_revision
    FROM platform.sync_revisiones r
    JOIN platform.sync_operaciones o ON o.id = r.operacion_id
    JOIN platform.estaciones e ON e.id = r.estacion_id
    LEFT JOIN platform.staff s ON s.id = o.staff_id
    LEFT JOIN platform.staff j ON j.id = r.revisado_por
"""


def codigos(motivo_codigo: str, detalle: Dict[str, Any]) -> set:
    """El motivo principal y los demás motivos que la misma operación dejó en su detalle."""
    return {motivo_codigo} | {o.get("motivo_codigo") for o in (detalle or {}).get("otros_motivos", []) if o.get("motivo_codigo")}


def _detalle_de(motivo: str, motivo_codigo: str, detalle: Dict[str, Any]) -> Dict[str, Any]:
    if motivo_codigo == motivo:
        return detalle or {}
    for o in (detalle or {}).get("otros_motivos", []):
        if o.get("motivo_codigo") == motivo:
            return o
    return {}


def posibles(entidad: str, motivo_codigo: str, detalle: Dict[str, Any]) -> tuple[List[str], List[str]]:
    if entidad in _SIN_DINERO:
        return ["visto"], []
    if entidad in _COBROS:
        cods = codigos(motivo_codigo, detalle)
        ajustes = []
        if entidad == "pagos_membresia":
            if cods & _AJUSTE_FECHA:
                ajustes.append("fecha_estacion")
            if cods & _AJUSTE_MOVER:
                ajustes.append("mover_a_membresia")
        return ["aplicar"] + (["ajustar"] if ajustes else []) + ["anular"], ajustes
    # Turnos, egresos y lo demás: se deja constancia y se aplica tal cual.
    return ["aplicar"], []


def _a_dto(fila: dict) -> RevisionDto:
    pendiente = fila["estado_revision"] == "pendiente_revision"
    res, ajustes = posibles(fila["entidad"], fila["motivo_codigo"], fila["detalle"]) if pendiente else ([], [])
    return RevisionDto(**fila, resoluciones_posibles=res, ajustes_posibles=ajustes)


def _error(codigo_http: int, codigo: str, mensaje: str) -> HTTPException:
    return HTTPException(status_code=codigo_http, detail={"codigo": codigo, "mensaje": mensaje})


class RevisionesService:
    @staticmethod
    async def listar(session: AsyncSession, gym_id: UUID, estado: str, limit: int, offset: int) -> ListadoRevisionesResponse:
        filtro = "" if estado == "todas" else "AND r.estado_revision = :estado"
        params = {"g": gym_id, "estado": estado, "limit": limit, "offset": offset}
        res = await session.execute(
            text("""
                SELECT count(*) FILTER (WHERE :estado = 'todas' OR r.estado_revision = :estado) AS total,
                       count(*) FILTER (WHERE r.estado_revision = 'pendiente_revision') AS pendientes
                FROM platform.sync_revisiones r WHERE r.gimnasio_id = :g
            """),
            {"g": gym_id, "estado": estado},
        )
        conteo = res.mappings().one()
        res = await session.execute(
            text(f"{_SELECT} WHERE r.gimnasio_id = :g {filtro} ORDER BY r.created_at DESC, r.id LIMIT :limit OFFSET :offset"),
            params,
        )
        return ListadoRevisionesResponse(
            total=conteo["total"], pendientes=conteo["pendientes"], items=[_a_dto(dict(f)) for f in res.mappings().all()]
        )

    @staticmethod
    async def _uno(session: AsyncSession, gym_id: UUID, revision_id: UUID) -> RevisionDto:
        res = await session.execute(text(f"{_SELECT} WHERE r.id = :id AND r.gimnasio_id = :g"), {"id": revision_id, "g": gym_id})
        return _a_dto(dict(res.mappings().one()))

    @staticmethod
    async def _pago(session: AsyncSession, gym_id: UUID, pago_id: str) -> dict:
        res = await session.execute(
            text("""
                SELECT p.id, p.membresia_id, p.es_venta, p.anulado, p.dias_agregados, p.created_at, m.deportista_id
                FROM platform.pagos_membresia p JOIN platform.membresias m ON m.id = p.membresia_id
                WHERE p.id = :p AND p.gimnasio_id = :g FOR UPDATE OF p
            """),
            {"p": pago_id, "g": gym_id},
        )
        pago = res.mappings().first()
        if pago is None:
            raise _error(status.HTTP_404_NOT_FOUND, "PAGO_NO_ENCONTRADO", "El pago de esta revisión ya no existe.")
        if pago["anulado"]:
            raise _error(status.HTTP_409_CONFLICT, "PAGO_YA_ANULADO", "El pago ya está anulado: solo se puede aplicar o anular la revisión.")
        return dict(pago)

    @classmethod
    async def destinos(cls, session: AsyncSession, gym_id: UUID, revision_id: UUID) -> List[MembresiaDestinoDto]:
        """Membresías vigentes del cliente a las que se pueden pasar los días pagados."""
        res = await session.execute(
            text("SELECT entidad, entidad_id FROM platform.sync_revisiones WHERE id = :id AND gimnasio_id = :g"),
            {"id": revision_id, "g": gym_id},
        )
        rev = res.mappings().first()
        if rev is None:
            raise _error(status.HTTP_404_NOT_FOUND, "REVISION_NO_ENCONTRADA", "No existe esa revisión en este gimnasio.")
        if rev["entidad"] != "pagos_membresia" or not rev["entidad_id"]:
            return []
        res = await session.execute(
            text("""
                SELECT m2.id, pl.nombre AS plan_nombre, m2.fecha_inicio, m2.fecha_vencimiento
                FROM platform.pagos_membresia p
                JOIN platform.membresias m ON m.id = p.membresia_id
                JOIN platform.membresias m2 ON m2.deportista_id = m.deportista_id AND m2.gimnasio_id = p.gimnasio_id
                JOIN platform.planes pl ON pl.id = m2.plan_id
                WHERE p.id = :p AND p.gimnasio_id = :g AND m2.id <> p.membresia_id AND m2.cancelada = false
                ORDER BY m2.fecha_vencimiento DESC
            """),
            {"p": rev["entidad_id"], "g": gym_id},
        )
        return [MembresiaDestinoDto(**dict(f)) for f in res.mappings().all()]

    @classmethod
    async def _ajustar_fecha(cls, session: AsyncSession, gym_id: UUID, rev: dict) -> Dict[str, Any]:
        pago = await cls._pago(session, gym_id, rev["entidad_id"])
        d = _detalle_de("FECHA_RENOVACION_DISTINTA", rev["motivo_codigo"], rev["detalle"])
        res = await session.execute(
            text("SELECT id, fecha_inicio, fecha_vencimiento FROM platform.membresias WHERE id = :m AND gimnasio_id = :g FOR UPDATE"),
            {"m": pago["membresia_id"], "g": gym_id},
        )
        memb = dict(res.mappings().one())
        if "fecha_estacion" in d:  # renovación
            nueva_inicio, nueva_venc = memb["fecha_inicio"], date.fromisoformat(d["fecha_estacion"])
        elif "vence_estacion" in d:  # venta de plan
            nueva_inicio, nueva_venc = date.fromisoformat(d["inicio_estacion"]), date.fromisoformat(d["vence_estacion"])
        else:
            raise _error(status.HTTP_409_CONFLICT, "AJUSTE_NO_DISPONIBLE", "La revisión no trae la fecha que calculó la estación.")
        await session.execute(
            text("UPDATE platform.membresias SET fecha_inicio = :i, fecha_vencimiento = :v, updated_at = now() WHERE id = :m"),
            {"i": nueva_inicio, "v": nueva_venc, "m": memb["id"]},
        )
        return {"tipo": "fecha_estacion", "membresia_id": str(memb["id"]),
                "antes": {"fecha_inicio": memb["fecha_inicio"].isoformat(), "fecha_vencimiento": memb["fecha_vencimiento"].isoformat()},
                "despues": {"fecha_inicio": nueva_inicio.isoformat(), "fecha_vencimiento": nueva_venc.isoformat()}}

    @classmethod
    async def _mover_dias(cls, session: AsyncSession, gym_id: UUID, rev: dict, destino_id: Optional[UUID]) -> Dict[str, Any]:
        if destino_id is None:
            raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "MEMBRESIA_DESTINO_REQUERIDA", "Elige la membresía que recibe los días pagados.")
        pago = await cls._pago(session, gym_id, rev["entidad_id"])
        res = await session.execute(
            text("""
                SELECT m.id, m.deportista_id, m.cancelada, m.fecha_vencimiento,
                       COALESCE(m.plan_duracion_dias_vendida, pl.duracion_dias) AS dias_plan
                FROM platform.membresias m JOIN platform.planes pl ON pl.id = m.plan_id
                WHERE m.id = :m AND m.gimnasio_id = :g FOR UPDATE OF m
            """),
            {"m": destino_id, "g": gym_id},
        )
        destino = res.mappings().first()
        if destino is None or destino["deportista_id"] != pago["deportista_id"] or destino["cancelada"] or destino["id"] == pago["membresia_id"]:
            raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "MEMBRESIA_DESTINO_INVALIDA",
                         "La membresía elegida no es una membresía vigente de este mismo cliente.")
        origen_id = pago["membresia_id"]
        res = await session.execute(text("SELECT fecha_vencimiento FROM platform.membresias WHERE id = :m"), {"m": origen_id})
        origen_venc = res.scalar_one()
        # Días que se pasan: los que agregó el pago; si no agregó ninguno (renovó una cancelada), los del plan del destino.
        dias = int(pago["dias_agregados"]) if pago["dias_agregados"] else int(destino["dias_plan"] or 30)
        await session.execute(
            text("UPDATE platform.pagos_membresia SET membresia_id = :d, es_venta = false, dias_agregados = :dias WHERE id = :p"),
            {"d": destino["id"], "dias": dias, "p": pago["id"]},
        )
        origen_cancelada = False
        if pago["es_venta"]:
            # La membresía que creó la estación se queda sin su pago de venta: se cancela para que no dé días gratis.
            await session.execute(
                text("UPDATE platform.membresias SET cancelada = true, updated_at = now() WHERE id = :m AND gimnasio_id = :g"),
                {"m": origen_id, "g": gym_id},
            )
            origen_cancelada = True
        # Igual que una renovación hecha ese día (regla C2): se suma desde el vencimiento del destino.
        dia_pago = pago["created_at"].astimezone(LOCAL_TZ).date()
        res = await session.execute(text("SELECT dias_gracia_mora FROM platform.tenant WHERE id = :g"), {"g": gym_id})
        gracia_cfg = res.scalar()
        gracia = gracia_cfg if gracia_cfg is not None else 3
        en_gracia = False
        if destino["fecha_vencimiento"] < dia_pago:
            en_gracia = await CajaService.tuvo_checkin_en_gracia(session, gym_id, destino["deportista_id"], destino["fecha_vencimiento"], gracia)
        _, nueva = calcular_vencimiento_renovacion_c2(
            venc_actual=destino["fecha_vencimiento"], hoy=dia_pago, dias_duracion=dias, dias_gracia_mora=gracia,
            tuvo_checkin_en_gracia=en_gracia,
        )
        await session.execute(
            text("UPDATE platform.membresias SET fecha_vencimiento = :f, updated_at = now() WHERE id = :m"),
            {"f": nueva, "m": destino["id"]},
        )
        return {"tipo": "mover_a_membresia", "pago_id": str(pago["id"]), "dias": dias,
                "origen": {"membresia_id": str(origen_id), "fecha_vencimiento": origen_venc.isoformat(), "cancelada": origen_cancelada},
                "destino": {"membresia_id": str(destino["id"]), "antes": destino["fecha_vencimiento"].isoformat(), "despues": nueva.isoformat()}}

    @classmethod
    async def _anular(cls, session: AsyncSession, gym_id: UUID, rev: dict, jefe_id: UUID, jefe_nombre: str,
                      nota: str, tipo_medio: Optional[str], clave: str) -> Dict[str, Any]:
        motivo = f"Revisión de estación: {nota}"[:255]
        if rev["entidad"] == "ventas":
            res = await session.execute(
                text("SELECT tipo_medio FROM platform.ventas WHERE id = :v AND gimnasio_id = :g"), {"v": rev["entidad_id"], "g": gym_id},
            )
            original = res.scalar_one_or_none()
            if original is None:
                raise _error(status.HTTP_404_NOT_FOUND, "VENTA_NO_ENCONTRADA", "La venta de esta revisión ya no existe.")
            medio = tipo_medio or (original if original in ("efectivo", "otro") else "efectivo")
            await CajaService.anular_venta(session, gym_id, UUID(rev["entidad_id"]), jefe_id, jefe_nombre,
                                           AnularVentaRequest(motivo=motivo, tipo_medio_reembolso=medio), idempotency_key=clave)
            return {"tipo": "anulacion", "venta_id": rev["entidad_id"]}
        await CajaService.anular_pago_membresia(session, gym_id, UUID(rev["entidad_id"]), jefe_id, jefe_nombre,
                                                AnularPagoMembresiaRequest(motivo=motivo), idempotency_key=clave)
        return {"tipo": "anulacion", "pago_id": rev["entidad_id"]}

    @classmethod
    async def revisar(
        cls, session: AsyncSession, gym_id: UUID, revision_id: UUID, jefe_id: UUID, jefe_nombre: str, data: RevisarRequest,
        idempotency_key: Optional[str] = None,
    ) -> RevisionDto:
        clave = (idempotency_key or "").strip() or None
        if clave:
            res = await session.execute(
                text("SELECT id FROM platform.sync_revisiones WHERE gimnasio_id = :g AND idempotency_key = :k"), {"g": gym_id, "k": clave},
            )
            previa = res.scalar_one_or_none()
            if previa is not None:
                if previa != revision_id:
                    raise _error(status.HTTP_409_CONFLICT, "CLAVE_IDEMPOTENCIA_EN_USO", "Esta clave de envío ya se usó en otra revisión.")
                return await cls._uno(session, gym_id, revision_id)

        res = await session.execute(
            text("""SELECT id, entidad, entidad_id, motivo_codigo, detalle, estado_revision
                    FROM platform.sync_revisiones WHERE id = :id AND gimnasio_id = :g FOR UPDATE"""),
            {"id": revision_id, "g": gym_id},
        )
        actual = res.mappings().first()
        if not actual:
            raise _error(status.HTTP_404_NOT_FOUND, "REVISION_NO_ENCONTRADA", "No existe esa revisión en este gimnasio.")
        actual = dict(actual)
        if actual["estado_revision"] != "pendiente_revision":
            raise _error(status.HTTP_409_CONFLICT, "REVISION_YA_REVISADA", "Esta revisión ya fue cerrada. Solo se revisa una vez.")
        nota = data.nota.strip()
        if len(nota) < 4:
            raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "NOTA_REQUERIDA", "Escribe una nota de al menos 4 letras.")

        resoluciones, ajustes = posibles(actual["entidad"], actual["motivo_codigo"], actual["detalle"])
        if data.resolucion not in resoluciones:
            raise _error(status.HTTP_409_CONFLICT, "RESOLUCION_NO_DISPONIBLE",
                         "Esa resolución no aplica a lo que quedó por revisar." if data.resolucion != "visto" else
                         "Este movimiento tiene dinero y no se puede cerrar solo con 'visto'.")
        if data.resolucion in ("ajustar", "anular") and not actual["entidad_id"]:
            raise _error(status.HTTP_409_CONFLICT, "RESOLUCION_NO_DISPONIBLE", "La revisión no dice a qué movimiento pertenece.")

        ajuste: Optional[Dict[str, Any]] = None
        if data.resolucion == "ajustar":
            if data.ajuste is None or data.ajuste.tipo not in ajustes:
                raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "AJUSTE_NO_DISPONIBLE",
                             "Elige un ajuste de los que permite esta revisión.")
            if data.ajuste.tipo == "fecha_estacion":
                ajuste = await cls._ajustar_fecha(session, gym_id, actual)
            else:
                ajuste = await cls._mover_dias(session, gym_id, actual, data.ajuste.membresia_destino_id)
        elif data.resolucion == "anular":
            # Clave fija por revisión: un doble clic o un reintento nunca devuelve el dinero dos veces.
            ajuste = await cls._anular(session, gym_id, actual, jefe_id, jefe_nombre, nota, data.tipo_medio_reembolso,
                                       f"revision-{revision_id}")

        await session.execute(
            text("""
                UPDATE platform.sync_revisiones
                SET estado_revision = 'revisado', resolucion = :res, revisado_por = :jefe, revisado_en = now(), nota_revision = :nota,
                    ajuste = CAST(:ajuste AS jsonb), idempotency_key = :clave
                WHERE id = :id AND gimnasio_id = :g
            """),
            {"res": data.resolucion, "jefe": jefe_id, "nota": nota, "id": revision_id, "g": gym_id,
             "ajuste": json.dumps(ajuste, default=str) if ajuste is not None else None, "clave": clave},
        )
        await AuditService.registrar(
            session=session, gimnasio_id=gym_id, actor_id=jefe_id, actor_nombre=jefe_nombre,
            accion="REVISAR_SYNC", entidad=actual["entidad"], entidad_id=actual["entidad_id"],
            detalle={"revision_id": str(revision_id), "motivo_codigo": actual["motivo_codigo"], "resolucion": data.resolucion,
                     "nota": nota, "ajuste": ajuste},
        )
        return await cls._uno(session, gym_id, revision_id)
