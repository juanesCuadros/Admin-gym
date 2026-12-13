"""
Arma el cuerpo de la factura de Factus a partir de un cobro de GymDesk (funciones puras).

Reglas (docs/PLAN-LINEA-WEB-2026-12.md §0 y §2):
- Los precios del gimnasio son finales (IVA incluido). Factus pide el precio sin impuesto: la base se
  calcula a 2 decimales y la diferencia de centavos contra lo pagado va en `cash_rounding_amount`.
- IVA por tipo de ítem: "19", "5" o "excluido". Sin valor configurado, ese tipo no se factura.
- Ningún medio de pago se transmite sin su código DIAN (CaféPOS mandaba "42" = consignación por error).
- `numbering_range_id` siempre viaja (Factus lo exige aunque su documentación diga que no).
- `allowance_charges` no se envía: vacío hace que Factus rechace la factura entera.
"""
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Dict, List, Optional, Tuple

DOS = Decimal("0.01")

# Catálogo de medios de pago de la DIAN publicado por Factus (verificado por CaféPOS el 14-sep-2026).
CODIGOS_MEDIO_DIAN: Dict[str, str] = {
    "10": "Efectivo",
    "20": "Cheque",
    "42": "Consignación",
    "47": "Transferencia",
    "48": "Tarjeta crédito",
    "49": "Tarjeta débito",
    "71": "Bonos",
    "72": "Vales",
    "ZZZ": "Otro",
}

# Tipo de documento de GymDesk → código DIAN de `identification_document_code`.
# (CC 13, TI 12, CE 22, PAS 41, NIT 31, RC 11, PPT 48 — por confirmar PPT en el sandbox.)
DOCUMENTO_DIAN: Dict[str, str] = {
    "CC": "13",
    "TI": "12",
    "CE": "22",
    "PAS": "41",
    "PPT": "48",
    "RC": "11",
    "NIT": "31",
}

TIPOS_ITEM = ("membresia", "pase", "producto")
TARIFAS = {"19": Decimal("19"), "5": Decimal("5"), "excluido": Decimal("0")}


class NoFacturable(Exception):
    def __init__(self, codigo: str, mensaje: str, detalles: Optional[dict] = None):
        super().__init__(mensaje)
        self.codigo = codigo
        self.mensaje = mensaje
        self.detalles = detalles


def _m(valor: Decimal) -> str:
    return str(valor.quantize(DOS, rounding=ROUND_HALF_UP))


def tipo_de_item(tipo_venta: str) -> str:
    """venta_items.tipo → tipo de IVA configurable."""
    if tipo_venta == "producto":
        return "producto"
    if tipo_venta in ("pase_dia", "pase_clase"):
        return "pase"
    return "membresia"


def item_factus(
    codigo: str, nombre: str, cantidad: int, precio_final_unit: Decimal, tarifa: Optional[str]
) -> Tuple[Dict[str, Any], Decimal]:
    """Devuelve el ítem de Factus y el total que Factus calculará para la línea (base + impuesto)."""
    if tarifa not in TARIFAS:
        raise NoFacturable(
            "IVA_NO_CONFIGURADO",
            "El IVA de este tipo de ítem no está configurado. El Jefe lo configura en Configuración → Facturación.",
        )
    tasa = TARIFAS[tarifa]
    precio = Decimal(precio_final_unit)
    base_unit = (precio / (Decimal(1) + tasa / 100)).quantize(DOS, rounding=ROUND_HALF_UP)
    bruto = (base_unit * cantidad).quantize(DOS, rounding=ROUND_HALF_UP)
    impuesto = (bruto * tasa / 100).quantize(DOS, rounding=ROUND_HALF_UP)
    tax: Dict[str, Any] = {"code": "01", "rate": _m(tasa)}
    if tarifa == "excluido":
        tax["is_excluded"] = True
    item = {
        "code_reference": codigo[:60],
        "name": nombre[:200],
        "quantity": _m(Decimal(cantidad)),
        "discount_rate": "0.00",
        "price": _m(base_unit),
        "unit_measure_code": "94",
        "standard_code": "999",
        "taxes": [tax],
    }
    return item, bruto + impuesto


def pagos_factus(medios: List[Tuple[str, Decimal]], medios_dian: Dict[str, str]) -> List[Dict[str, Any]]:
    """medios = [(metodo, monto)]. Todos al contado (payment_form 1)."""
    pagos = []
    for metodo, monto in medios:
        codigo = medios_dian.get(metodo.strip().lower())
        if not codigo or codigo not in CODIGOS_MEDIO_DIAN:
            raise NoFacturable(
                "MEDIO_SIN_CODIGO_DIAN",
                f"El medio de pago '{metodo}' no tiene código DIAN. El Jefe lo asigna en Configuración → Facturación.",
                {"metodo": metodo},
            )
        pagos.append({"payment_form": "1", "payment_method_code": codigo, "amount": _m(Decimal(monto))})
    return pagos


def cliente_factus(cliente: Dict[str, Any]) -> Dict[str, Any]:
    """Comprador. NIT = persona jurídica (va en `company`); cualquier otro documento = natural (`names`)."""
    tipo = cliente["tipo_documento"]
    es_juridica = tipo == "NIT"
    c: Dict[str, Any] = {
        "identification_document_code": DOCUMENTO_DIAN[tipo],
        "identification": cliente["documento"],
        "legal_organization_code": "1" if es_juridica else "2",
        "tribute_code": "ZZ",
    }
    if es_juridica:
        c["company"] = cliente["nombre"]
        if cliente.get("dv"):
            c["dv"] = cliente["dv"]
    else:
        c["names"] = cliente["nombre"]
    for origen, destino in (("correo", "email"), ("telefono", "phone"), ("direccion", "address")):
        if cliente.get(origen):
            c[destino] = cliente[origen]
    return c


def redondeo(pagado: Decimal, total_factus: Decimal) -> Decimal:
    """Diferencia de centavos entre lo pagado y lo que Factus calcula. Factus admite ±500."""
    dif = (Decimal(pagado) - total_factus).quantize(DOS, rounding=ROUND_HALF_UP)
    if abs(dif) > 500:
        raise NoFacturable("TOTALES_NO_CUADRAN", "Los totales de la factura no cuadran con lo pagado.")
    return dif


def cuerpo_factura(
    reference_code: str,
    numbering_range_id: int,
    cliente: Dict[str, Any],
    items: List[Dict[str, Any]],
    pagos: List[Dict[str, Any]],
    redondeo_valor: Decimal,
) -> Dict[str, Any]:
    return {
        "numbering_range_id": numbering_range_id,
        "reference_code": reference_code,
        "document": "01",
        "operation_type": "10",
        "payment_details": pagos,
        "cash_rounding_amount": _m(redondeo_valor),
        "customer": cliente_factus(cliente),
        "items": items,
    }


def cuerpo_nota_credito(
    reference_code: str,
    numbering_range_id: int,
    numero_factura: str,
    items: List[Dict[str, Any]],
    pagos: List[Dict[str, Any]],
    observacion: str,
) -> Dict[str, Any]:
    """Anulación total (concepto 2). Factus toma al comprador de la factura referenciada."""
    return {
        "numbering_range_id": numbering_range_id,
        "correction_concept_code": "2",
        "reference_code": reference_code,
        "bill_number": numero_factura,
        "observation": observacion[:250],
        "payment_details": pagos,
        "items": items,
    }
