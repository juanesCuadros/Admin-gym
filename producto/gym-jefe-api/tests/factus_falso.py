"""
Factus de prueba: un `httpx.MockTransport` que responde como el sandbox (formas tomadas de la respuesta real
documentada en la skill de facturas y de lo que vio CaféPOS en producción). Guarda cada cuerpo recibido para
revisar lo que se envió. Solo para pruebas: el código del producto llama a la red real.
"""
import json
from typing import Callable, List, Optional
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.modules.facturacion import factus
from app.modules.facturacion.cifrado import cifrar
from tests.conftest import ADMIN_URL


class FactusFalso:
    def __init__(self):
        self.recibidos: List[dict] = []
        self.modo_factura = "aceptar"   # aceptar | observaciones | rechazar_422 | caer_500 | no_validar
        self.modo_nota = "aceptar"
        self.consecutivo = 100

    def _manejar(self, request: httpx.Request) -> httpx.Response:
        ruta = request.url.path
        if ruta == "/oauth/token":
            return httpx.Response(200, json={"access_token": "token-de-prueba", "expires_in": 3600})
        cuerpo = json.loads(request.content or b"{}")
        self.recibidos.append({"ruta": ruta, "cuerpo": cuerpo, "auth": request.headers.get("authorization")})
        modo = self.modo_factura if ruta == "/v2/bills/validate" else self.modo_nota
        if modo == "rechazar_422":
            return httpx.Response(422, json={"message": "Validación", "data": {"errors": {"customer.identification": ["inválido"]}}})
        if modo == "caer_500":
            return httpx.Response(500, json={"message": "Server Error"})
        self.consecutivo += 1
        prefijo = "SETP" if ruta == "/v2/bills/validate" else "NC"
        data = {
            "reference_code": cuerpo.get("reference_code"),
            "number": f"{prefijo}{self.consecutivo}",
            "is_validated": modo != "no_validar",
            "errors": {"FAJ44b": "Nit o documento no coincide"} if modo == "observaciones" else {},
            "cufe": f"cufe-{self.consecutivo}",
            "links": {"qr": f"https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=cufe-{self.consecutivo}",
                      "public_url": f"https://app-sandbox.factus.com.co/documents/{self.consecutivo}"},
            "totals": {"total": "0"},
        }
        return httpx.Response(201, json={"status": "Created", "message": "ok", "data": data})

    def instalar(self) -> None:
        factus.TRANSPORTE = httpx.MockTransport(self._manejar)

    @staticmethod
    def quitar() -> None:
        factus.TRANSPORTE = None

    def facturas(self) -> List[dict]:
        return [r["cuerpo"] for r in self.recibidos if r["ruta"] == "/v2/bills/validate"]

    def notas(self) -> List[dict]:
        return [r["cuerpo"] for r in self.recibidos if r["ruta"] == "/v2/credit-notes/validate"]


async def admin_sql(sentencia: str, **params):
    engine = create_async_engine(ADMIN_URL)
    async with engine.begin() as con:
        res = await con.execute(text(sentencia), params)
        filas = res.mappings().all() if res.returns_rows else None
    await engine.dispose()
    return filas


async def habilitar_facturacion(
    gym_id: UUID,
    *,
    impuestos: Optional[dict] = None,
    medios: Optional[dict] = None,
    credenciales: bool = True,
) -> None:
    """Deja la facturación como la dejaría el Super-Admin (credenciales cifradas, rangos) más el Jefe."""
    impuestos = {"membresia": "19", "pase": "excluido", "producto": "19"} if impuestos is None else impuestos
    medios = {"efectivo": "10", "nequi": "47", "datafono": "48"} if medios is None else medios
    c = (lambda v: cifrar(v, gym_id)) if credenciales else (lambda v: None)
    await admin_sql(
        """
        INSERT INTO platform.facturacion_config
          (gimnasio_id, habilitada, ambiente, nit, dv, razon_social, cred_client_id, cred_client_secret,
           cred_username, cred_password, rango_factura_id, rango_nota_credito_id, rango_prefijo, rango_desde,
           rango_hasta, resolucion_vence, conexion_verificada_en, impuestos, medios_dian)
        VALUES (:g, true, 'pruebas', '900123456', '7', 'Gimnasio de Pruebas SAS', :ci, :cs, :u, :p, 8, 9, 'SETP',
                1, 1000, current_date + 365, now(), CAST(:i AS jsonb), CAST(:m AS jsonb))
        ON CONFLICT (gimnasio_id) DO UPDATE SET habilitada = true, impuestos = EXCLUDED.impuestos,
          medios_dian = EXCLUDED.medios_dian, cred_client_id = EXCLUDED.cred_client_id,
          cred_client_secret = EXCLUDED.cred_client_secret, cred_username = EXCLUDED.cred_username,
          cred_password = EXCLUDED.cred_password, conexion_verificada_en = now(), rango_factura_id = 8,
          rango_nota_credito_id = 9
        """,
        g=gym_id, ci=c("cliente-id"), cs=c("secreto"), u=c("usuario@gym.co"), p=c("clave-factus"),
        i=json.dumps(impuestos), m=json.dumps(medios),
    )
    await admin_sql(
        "UPDATE platform.tenant SET metodos_pago = CAST(:m AS jsonb) WHERE id = :g",
        g=gym_id, m=json.dumps(list(medios.keys())),
    )


Manejador = Callable[[httpx.Request], httpx.Response]
