-- Criação do banco de dados
-- Execute: psql -U postgres -f init.sql

CREATE DATABASE cartorio_db;

\c cartorio_db;

-- Tabela de usuários
CREATE TABLE usuarios (
    id SERIAL PRIMARY KEY,
    nome VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    senha VARCHAR(255) NOT NULL,
    cargo VARCHAR(50) NOT NULL CHECK (cargo IN ('Supervisor', 'Coordenador', 'Registrador', 'Atendente')),
    ativo BOOLEAN DEFAULT true,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Tabela de configurações (chave/valor)
CREATE TABLE configuracoes (
    chave VARCHAR(100) PRIMARY KEY,
    valor TEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Tabela de tipos de serviço
CREATE TABLE servicos (
    id SERIAL PRIMARY KEY,
    nome VARCHAR(255) NOT NULL,
    prazo INTEGER,
    tipo_prazo VARCHAR(20) NOT NULL CHECK (tipo_prazo IN ('uteis', 'corridos', 'sem_prazo')),
    ativo BOOLEAN DEFAULT true,
    visivel_atendimento BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Tabela de protocolos
CREATE TABLE protocolos (
    id SERIAL PRIMARY KEY,
    numero VARCHAR(100) UNIQUE NOT NULL,
    servico_id INTEGER REFERENCES servicos(id) ON DELETE RESTRICT,
    responsavel_id INTEGER REFERENCES usuarios(id) ON DELETE RESTRICT,
    data_entrada DATE NOT NULL,
    data_vencimento DATE,
    data_conclusao DATE,
    status VARCHAR(20) DEFAULT 'andamento' CHECK (status IN ('andamento', 'concluido', 'cancelado')),
    observacoes TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    devolvido_por_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    devolvido_em TIMESTAMP,
    situacao VARCHAR(100),
    prazo_base_data DATE
);

-- Tabela de feriados
CREATE TABLE feriados (
    id SERIAL PRIMARY KEY,
    data DATE NOT NULL UNIQUE,
    descricao VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Tabela de histórico/auditoria
CREATE TABLE historico (
    id SERIAL PRIMARY KEY,
    protocolo_id INTEGER REFERENCES protocolos(id) ON DELETE CASCADE,
    usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    acao VARCHAR(100) NOT NULL,
    descricao TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Encaminhamentos de protocolo concluído para o setor de Atendimento
CREATE TABLE protocolo_encaminhamentos_atendimento (
    id SERIAL PRIMARY KEY,
    protocolo_id INTEGER NOT NULL REFERENCES protocolos(id) ON DELETE CASCADE,
    tipo VARCHAR(30) NOT NULL CHECK (tipo IN ('orcamento', 'nota_devolutiva')),
    onr BOOLEAN NOT NULL DEFAULT false,
    enviado_por_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    setor_origem VARCHAR(100),
    enviado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status VARCHAR(20) NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'concluido')),
    concluido_por_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    concluido_em TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Fila de Conferência (migration 010)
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

-- Índices para melhor performance
CREATE INDEX idx_protocolos_status ON protocolos(status);
CREATE INDEX idx_protocolos_responsavel ON protocolos(responsavel_id);
CREATE INDEX idx_protocolos_data_vencimento ON protocolos(data_vencimento);
CREATE INDEX idx_feriados_data ON feriados(data);

-- Inserir usuário supervisor padrão (senha: admin123)
INSERT INTO usuarios (nome, email, senha, cargo) 
-- bcrypt hash real de "admin123"
VALUES ('Administrador', 'admin@cartorio.com', '$2b$10$U12/wJRP2m7XXf.aDzingeLjY1DLMZ7xkLCUT42eCjmaFgi/nFVBW', 'Supervisor');

-- Inserir alguns serviços padrão
INSERT INTO servicos (nome, prazo, tipo_prazo) VALUES
('Usucapião', 20, 'uteis'),
('Registro de Compra e Venda', 15, 'uteis'),
('Averbação', 10, 'uteis'),
('Certidão', 5, 'uteis'),
('Escritura Pública', 12, 'uteis');

-- Inserir feriados nacionais de 2026
INSERT INTO feriados (data, descricao) VALUES
('2026-01-01', 'Ano Novo'),
('2026-02-16', 'Carnaval'),
('2026-02-17', 'Carnaval'),
('2026-04-03', 'Sexta-feira Santa'),
('2026-04-21', 'Tiradentes'),
('2026-05-01', 'Dia do Trabalho'),
('2026-06-04', 'Corpus Christi'),
('2026-09-07', 'Independência do Brasil'),
('2026-10-12', 'Nossa Senhora Aparecida'),
('2026-11-02', 'Finados'),
('2026-11-15', 'Proclamação da República'),
('2026-12-25', 'Natal');

-- Função para atualizar updated_at automaticamente
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Triggers para updated_at
CREATE TRIGGER update_usuarios_updated_at BEFORE UPDATE ON usuarios
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_servicos_updated_at BEFORE UPDATE ON servicos
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_protocolos_updated_at BEFORE UPDATE ON protocolos
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO postgres;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres;
