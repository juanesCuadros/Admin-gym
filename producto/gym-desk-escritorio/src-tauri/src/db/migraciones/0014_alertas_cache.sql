-- GymDesk Escritorio · esquema local · alertas internas del gimnasio
--
-- Lo último que respondió `GET /sync/alertas`, tal cual, para mostrarlo al abrir la app también sin red
-- (con la hora en que lo generó el servidor). La estación filtra por permiso según quién tiene la sesión.
CREATE TABLE alertas_cache (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  generado_en  TEXT NOT NULL,
  recibida_en  TEXT NOT NULL,
  cuerpo       TEXT NOT NULL      -- la respuesta completa del servidor (JSON)
);
