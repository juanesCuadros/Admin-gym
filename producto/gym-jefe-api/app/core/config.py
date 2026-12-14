from typing import List, Union
from pydantic import AnyHttpUrl, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore"
    )

    PROJECT_NAME: str = "GymDesk - Sistema Web del Gimnasio"
    VERSION: str = "1.0.0"
    ENVIRONMENT: str = "development"
    DEBUG: bool = True

    # Base de Datos
    DATABASE_URL: str = "postgresql+asyncpg://gymos_platform:cambiar_password@localhost:5432/gymos"

    # JWT
    JWT_SECRET_KEY: str = "cambiar_esta_clave_secreta_jwt_por_cadena_segura_de_32_caracteres"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # Zona Horaria Operativa
    TIMEZONE: str = "America/Bogota"

    # Cifrado Biométrico de Huellas (RNF-01) - Obligatorio sin default
    BIOMETRIC_ENCRYPTION_KEY: str

    @field_validator("BIOMETRIC_ENCRYPTION_KEY")
    @classmethod
    def validate_biometric_encryption_key(cls, v: str) -> str:
        key_str = v.strip()
        try:
            key_bytes = bytes.fromhex(key_str)
        except ValueError:
            raise ValueError("BIOMETRIC_ENCRYPTION_KEY debe ser una cadena hexadecimal válida.")
        if len(key_bytes) != 32:
            raise ValueError(
                f"BIOMETRIC_ENCRYPTION_KEY debe tener exactamente 32 bytes (64 caracteres hexadecimales). Longitud recibida: {len(key_bytes)} bytes."
            )
        return key_str

    # QR firmado de entrada (E-44): semilla Ed25519 de 32 bytes en hexadecimal (64 caracteres).
    # Opcional: sin ella los QR se siguen registrando al pagar, pero el portal no puede mostrarlos.
    # Se genera con `python scripts/generar_llave_qr.py`. CREDENCIAL_QR_KID identifica la llave (1–255)
    # para poder cambiarla más adelante sin invalidar de golpe los QR ya entregados.
    CREDENCIAL_QR_LLAVE_PRIVADA: str = ""
    CREDENCIAL_QR_KID: int = 1

    @field_validator("CREDENCIAL_QR_LLAVE_PRIVADA")
    @classmethod
    def validate_credencial_qr_llave(cls, v: str) -> str:
        v = v.strip()
        if not v:
            return v
        try:
            semilla = bytes.fromhex(v)
        except ValueError:
            raise ValueError("CREDENCIAL_QR_LLAVE_PRIVADA debe ser una cadena hexadecimal válida.")
        if len(semilla) != 32:
            raise ValueError("CREDENCIAL_QR_LLAVE_PRIVADA debe tener 32 bytes (64 caracteres hexadecimales).")
        return v

    @field_validator("CREDENCIAL_QR_KID")
    @classmethod
    def validate_credencial_qr_kid(cls, v: int) -> int:
        if not 1 <= v <= 255:
            raise ValueError("CREDENCIAL_QR_KID debe estar entre 1 y 255.")
        return v

    # Correo saliente (app/core/email): 'log' escribe el correo en el log; 'resend' lo envía por Resend.
    EMAIL_MODO: str = "log"
    RESEND_API_KEY: str = ""
    EMAIL_REMITENTE: str = "GymDesk <onboarding@resend.dev>"
    # Base de la URL pública del Sistema Web. Admite el marcador {subdominio}
    # (p. ej. https://{subdominio}.gymos.co); sin marcador se agrega ?subdominio=.
    APP_URL_BASE: str = "http://localhost:3000"

    @field_validator("EMAIL_MODO")
    @classmethod
    def validate_email_modo(cls, v: str) -> str:
        v = v.strip().lower()
        if v not in ("log", "resend"):
            raise ValueError("EMAIL_MODO debe ser 'log' o 'resend'.")
        return v

    # Facturación electrónica (Factus). La llave descifra las credenciales que carga el Super-Admin
    # (misma llave en super-admin-api). Vacía = el servidor no puede transmitir; nada más se rompe.
    FACTUS_ENCRYPTION_KEY: str = ""
    FACTUS_TIMEOUT_SEGUNDOS: float = 15.0
    FACTUS_MAX_INTENTOS: int = 5
    # Trabajo de reintento de documentos DIAN pendientes (en segundos). 0 = apagado.
    FACTUS_REINTENTO_CADA: int = 300

    # CORS
    CORS_ORIGINS: List[str] =["http://localhost:3000", "http://localhost:5173", "app://electron"]

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def assemble_cors_origins(cls, v: Union[str, List[str]]) -> List[str]:
        if isinstance(v, str) and not v.startswith("["):
            return [i.strip() for i in v.split(",")]
        elif isinstance(v, list):
            return v
        import json
        return json.loads(v)


settings = Settings()
