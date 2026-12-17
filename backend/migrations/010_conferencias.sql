-- Fluxo "Fila de Conferência": o registrador que termina o trabalho pode enviar o
-- protocolo para conferência. Isso CONCLUI o protocolo (conta a produtividade de
-- quem executou) e o coloca na Fila de Conferência, onde ele tem 24 horas ÚTEIS
-- para ser puxado por OUTRO registrador (o limite é calculado no backend, em
-- services/prazo-service.js -> calcularLimiteConferencia). Passado o limite só
-- há destaque visual; o protocolo continua na fila.
--
-- NÃO usa protocolos.status pra isso (esse campo só aceita os 5 códigos
-- internos fixos). O estado pendente/puxado/cancelado fica isolado nesta tabela,
-- no mesmo padrão de protocolo_encaminhamentos_atendimento (migration 008).
--
-- ORDEM OBRIGATÓRIA: aplicar esta migration ANTES de subir o código novo -
-- GET /api/protocolos passa a fazer LEFT JOIN nesta tabela e, sem ela, a
-- listagem de protocolos retorna 500.
--
-- Execute manualmente no banco já existente:
--   psql -U postgres -d cartorio_db -f backend/migrations/010_conferencias.sql
-- ou, via docker:
--   cat backend/migrations/010_conferencias.sql | docker compose exec -T postgres psql -U postgres -d cartorio_db
--
-- Idempotente: pode ser executado mais de uma vez sem erro.

CREATE TABLE IF NOT EXISTS protocolo_conferencias (
    id serial PRIMARY KEY,
    protocolo_id integer NOT NULL REFERENCES protocolos(id) ON DELETE CASCADE,
    executado_por_id integer REFERENCES usuarios(id),
    enviado_por_id integer NOT NULL REFERENCES usuarios(id),
    enviado_em timestamptz NOT NULL DEFAULT NOW(),
    prazo_limite timestamptz NOT NULL,
    status varchar(20) NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'puxado', 'cancelado')),
    puxado_por_id integer REFERENCES usuarios(id),
    distribuido_por_id integer REFERENCES usuarios(id),
    puxado_em timestamptz,
    cancelado_por_id integer REFERENCES usuarios(id),
    cancelado_em timestamptz,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conferencias_protocolo ON protocolo_conferencias(protocolo_id);
CREATE INDEX IF NOT EXISTS idx_conferencias_status ON protocolo_conferencias(status);
-- No máximo uma conferência pendente por protocolo.
CREATE UNIQUE INDEX IF NOT EXISTS uq_conferencias_pendente_por_protocolo
    ON protocolo_conferencias(protocolo_id) WHERE status = 'pendente';
