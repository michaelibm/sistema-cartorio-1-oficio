import React, { useEffect, useState, useCallback } from "react";
import { API_URL, getServicos, getFuncionarios } from "../services/api";
import "./Protocolos.css";

const PRIORIDADE_CONFIG = {
  1: { label: "Baixa",   cor: "var(--gray-500)", bg: "var(--gray-100)", emoji: "🔵" },
  2: { label: "Média",   cor: "var(--amber-600-texto)", bg: "var(--amber-100)", emoji: "🟡" },
  3: { label: "Oficial", cor: "var(--red-600-texto)", bg: "var(--red-100)", emoji: "🔴" },
};

export default function FilaRegistrador({ usuario }) {
  const [fila, setFila] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selecionados, setSelecionados] = useState(new Set());
  const [iniciando, setIniciando] = useState(false);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");
  const [modalConfirm, setModalConfirm] = useState(null);
  const [busca, setBusca] = useState("");
  const [servicos, setServicos] = useState([]);
  const [servicoEscolhido, setServicoEscolhido] = useState("");
  const [registradores, setRegistradores] = useState([]);
  const [modalDistribuir, setModalDistribuir] = useState(false);
  const [registradorEscolhido, setRegistradorEscolhido] = useState("");
  const [servicoDistribuir, setServicoDistribuir] = useState("");
  const [distribuindo, setDistribuindo] = useState(false);

  const podeDistribuir = usuario?.cargo === "Supervisor";

  const carregar = useCallback(async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem("token");
      const resp = await fetch(`${API_URL}/protocolos?status=aguardando`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await resp.json();
      const ordenada = Array.isArray(data)
        ? data.sort((a, b) => {
            if ((b.prioridade || 2) !== (a.prioridade || 2)) return (b.prioridade || 2) - (a.prioridade || 2);
            return new Date(a.data_entrada) - new Date(b.data_entrada);
          })
        : [];
      setFila(ordenada);
    } catch {
      setErro("Erro ao carregar fila");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    carregar();
    const interval = setInterval(carregar, 30000);
    return () => clearInterval(interval);
  }, [carregar]);

  useEffect(() => {
    getServicos().then((res) => setServicos(Array.isArray(res) ? res : [])).catch(() => {});
  }, []);

  useEffect(() => {
    if (!podeDistribuir) return;
    getFuncionarios()
      .then((res) => setRegistradores(Array.isArray(res) ? res.filter((f) => f.cargo === "Registrador" && f.ativo) : []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [podeDistribuir]);

  const toggleSelecionado = (id) => {
    setSelecionados((prev) => {
      const novo = new Set(prev);
      novo.has(id) ? novo.delete(id) : novo.add(id);
      return novo;
    });
  };

  const puxarUm = async (protocoloId, servicoId, responsavelId) => {
    const token = localStorage.getItem("token");
    const resp = await fetch(`${API_URL}/protocolos/${protocoloId}/transferir`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        novo_responsavel_id: responsavelId || usuario?.id,
        puxar_fila: true,
        ...(servicoId ? { servico_id: Number(servicoId) } : {}),
      }),
    });
    return resp.ok;
  };

  const iniciarSelecionados = async () => {
    setIniciando(true);
    setErro(""); setSucesso("");
    let ok = 0;
    for (const id of selecionados) {
      if (await puxarUm(id)) ok++;
    }
    setSelecionados(new Set());
    setModalConfirm(null);
    await carregar();
    setSucesso(`✅ ${ok} protocolo(s) iniciado(s)! Acesse Protocolos para trabalhar.`);
    setTimeout(() => setSucesso(""), 7000);
    setIniciando(false);
  };

  const distribuirSelecionados = async () => {
    if (!registradorEscolhido || !servicoDistribuir) return;
    setDistribuindo(true);
    setErro(""); setSucesso("");
    let ok = 0;
    for (const id of selecionados) {
      if (await puxarUm(id, servicoDistribuir, registradorEscolhido)) ok++;
    }
    const nomeRegistrador = registradores.find((r) => String(r.id) === String(registradorEscolhido))?.nome || "registrador";
    setSelecionados(new Set());
    setModalDistribuir(false);
    setRegistradorEscolhido("");
    setServicoDistribuir("");
    await carregar();
    setSucesso(`✅ ${ok} protocolo(s) distribuído(s) para ${nomeRegistrador}.`);
    setTimeout(() => setSucesso(""), 7000);
    setDistribuindo(false);
  };

  const iniciarUm = async (p) => {
    setIniciando(true);
    setErro(""); setSucesso("");
    const ok = await puxarUm(p.id, servicoEscolhido);
    setModalConfirm(null);
    setServicoEscolhido("");
    await carregar();
    if (ok) {
      setSucesso(`✅ Protocolo #${p.numero} iniciado! Acesse Protocolos para trabalhar.`);
      setTimeout(() => setSucesso(""), 7000);
    } else {
      setErro(`Erro ao puxar protocolo #${p.numero}`);
    }
    setIniciando(false);
  };

  const filaFiltrada = busca.trim()
    ? fila.filter((p) => String(p.numero).toLowerCase().includes(busca.trim().toLowerCase()))
    : fila;
  const oficiais = filaFiltrada.filter((p) => (p.prioridade || 2) === 3);
  const demais   = filaFiltrada.filter((p) => (p.prioridade || 2) !== 3);

  return (
    <div className="protocolos-container">
      <div className="protocolos-header">
        <h1 className="protocolos-title">📥 Fila de Atendimento</h1>
        <p className="protocolos-subtitle">Selecione os protocolos que deseja iniciar</p>
      </div>

      {erro && <div className="alert-moderno alert-error-moderno" style={{ marginBottom: "1rem" }}>{erro}</div>}
      {sucesso && (
        <div className="alert-moderno" style={{ background: "var(--green-50)", color: "var(--emerald-800)", border: "1px solid var(--emerald-100)", marginBottom: "1rem" }}>
          {sucesso}
        </div>
      )}

      {/* Barra de ação */}
      <div style={{
        display: "flex", justifyContent: "space-between", alignItems: "center",
        marginBottom: "1.25rem", padding: "1rem 1.25rem",
        background: "var(--cor-superficie)", borderRadius: 12, border: "1px solid var(--gray-200)",
        boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "1rem", flex: 1 }}>
          <input
            type="text"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="🔍 Buscar por número..."
            style={{
              padding: "0.5rem 0.75rem", borderRadius: 8, border: "1px solid var(--gray-200)",
              fontSize: 14, outline: "none", width: 220,
            }}
          />
          <span style={{ color: "var(--slate-500)", fontSize: 14 }}>
            <strong style={{ color: "var(--gray-800)" }}>{filaFiltrada.length}</strong>
            {busca ? ` de ${fila.length}` : ""} na fila
            {selecionados.size > 0 && (
              <> · <strong style={{ color: "var(--amber-500-texto)" }}>{selecionados.size}</strong> selecionado(s)</>
            )}
          </span>
          {selecionados.size > 0 && (
            <button onClick={() => setSelecionados(new Set())}
              style={{ fontSize: 12, color: "var(--slate-400)", background: "none", border: "none", cursor: "pointer" }}>
              Limpar seleção
            </button>
          )}
        </div>
        <div style={{ display: "flex", gap: "0.75rem" }}>
          <button className="btn btn-secondary" onClick={carregar} disabled={loading}>
            🔄 Atualizar
          </button>
          {selecionados.size > 0 && podeDistribuir && (
            <button className="btn btn-secondary"
              style={{ background: "linear-gradient(135deg, #6366f1, #4f46e5)", color: "white" }}
              onClick={() => { setRegistradorEscolhido(""); setServicoDistribuir(""); setModalDistribuir(true); }} disabled={distribuindo}>
              📤 Distribuir {selecionados.size} protocolo(s)
            </button>
          )}
          {selecionados.size > 0 && (
            <button className="btn btn-primary"
              style={{ background: "linear-gradient(135deg, #10b981, #059669)" }}
              onClick={() => setModalConfirm("multi")} disabled={iniciando}>
              ▶ Iniciar {selecionados.size} protocolo(s)
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div style={{ textAlign: "center", padding: "4rem", color: "var(--slate-400)" }}>
          <div style={{ fontSize: "2rem", marginBottom: "1rem" }}>⏳</div>
          Carregando fila...
        </div>
      ) : fila.length === 0 ? (
        <div style={{ textAlign: "center", padding: "5rem", background: "var(--cor-superficie)", borderRadius: 16, border: "1px solid var(--gray-200)" }}>
          <div style={{ fontSize: "3rem", marginBottom: "1rem" }}>✅</div>
          <div style={{ fontWeight: 700, fontSize: "1.1rem", color: "var(--gray-800)", marginBottom: 8 }}>Fila vazia!</div>
          <div style={{ color: "var(--slate-500)" }}>Nenhum protocolo aguardando atendimento.</div>
        </div>
      ) : (
        <>
          {oficiais.length > 0 && (
            <div style={{ marginBottom: "1.5rem" }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "var(--red-600-texto)", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: "0.75rem" }}>
                🔴 PRIORIDADE OFICIAL ({oficiais.length})
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
                {oficiais.map((p) => (
                  <CardProtocolo key={p.id} p={p} selecionado={selecionados.has(p.id)}
                    onToggle={() => toggleSelecionado(p.id)}
                    onPuxar={() => { setServicoEscolhido(""); setModalConfirm(p); }} />
                ))}
              </div>
            </div>
          )}

          {demais.length > 0 && (
            <div>
              {oficiais.length > 0 && (
                <div style={{ fontSize: 12, fontWeight: 700, color: "var(--slate-500)", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: "0.75rem" }}>
                  OUTROS ({demais.length})
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
                {demais.map((p) => (
                  <CardProtocolo key={p.id} p={p} selecionado={selecionados.has(p.id)}
                    onToggle={() => toggleSelecionado(p.id)}
                    onPuxar={() => { setServicoEscolhido(""); setModalConfirm(p); }} />
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Modal confirmação */}
      {modalConfirm && (
        <div className="modal-overlay" onClick={() => setModalConfirm(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div style={{ textAlign: "center", marginBottom: "1rem" }}>
              <span style={{ fontSize: "3rem" }}>📥</span>
            </div>
            <h2 style={{ textAlign: "center", marginBottom: "0.5rem" }}>Iniciar Atendimento</h2>

            {modalConfirm === "multi" ? (
              <p style={{ textAlign: "center", color: "var(--slate-500)", fontSize: 14, marginBottom: "1.25rem" }}>
                Você vai iniciar <strong>{selecionados.size} protocolo(s)</strong> simultaneamente.<br />
                Todos vão para <strong>Em andamento</strong> na sua lista.
              </p>
            ) : (
              <>
                <p style={{ textAlign: "center", color: "var(--slate-500)", fontSize: 14, marginBottom: "1.25rem" }}>
                  Protocolo <strong>#{modalConfirm.numero}</strong>
                  {modalConfirm.nome_cliente && <> — <strong>{modalConfirm.nome_cliente}</strong></>}
                  <br />Vai para <strong>Em andamento</strong> na sua lista.
                </p>

                <div className="form-group">
                  <label htmlFor="servico-puxar">Serviço que você irá realizar *</label>
                  <select
                    id="servico-puxar"
                    className="form-select"
                    value={servicoEscolhido}
                    onChange={(e) => setServicoEscolhido(e.target.value)}
                  >
                    <option value="">Selecione o serviço...</option>
                    {servicos.map((s) => (
                      <option key={s.id} value={s.id}>{s.nome}</option>
                    ))}
                  </select>
                </div>
              </>
            )}

            <div style={{ background: "var(--blue-100)", border: "1px solid var(--blue-300)", borderRadius: 8, padding: "0.75rem 1rem", marginBottom: "1.5rem", fontSize: 13, color: "var(--blue-800)" }}>
              💡 Acesse <strong>Protocolos</strong> para trabalhar neles após iniciar.
            </div>

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setModalConfirm(null)}>Cancelar</button>
              <button className="btn btn-primary"
                style={{ background: "linear-gradient(135deg, #10b981, #059669)" }}
                onClick={modalConfirm === "multi" ? iniciarSelecionados : () => iniciarUm(modalConfirm)}
                disabled={iniciando || (modalConfirm !== "multi" && !servicoEscolhido)}>
                {iniciando ? "⏳ Iniciando..." : "▶ Confirmar e Iniciar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Distribuir (Supervisor) */}
      {modalDistribuir && (
        <div className="modal-overlay" onClick={() => setModalDistribuir(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div style={{ textAlign: "center", marginBottom: "1rem" }}>
              <span style={{ fontSize: "3rem" }}>📤</span>
            </div>
            <h2 style={{ textAlign: "center", marginBottom: "0.5rem" }}>Distribuir Protocolos</h2>
            <p style={{ textAlign: "center", color: "var(--slate-500)", fontSize: 14, marginBottom: "1.25rem" }}>
              Você vai distribuir <strong>{selecionados.size} protocolo(s)</strong> selecionado(s)
              para um registrador. Todos vão para <strong>Em andamento</strong> na lista dele.
            </p>

            <div className="form-group">
              <label htmlFor="registrador-distribuir">Registrador *</label>
              <select
                id="registrador-distribuir"
                className="form-select"
                value={registradorEscolhido}
                onChange={(e) => setRegistradorEscolhido(e.target.value)}
              >
                <option value="">Selecione o registrador...</option>
                {registradores.map((r) => (
                  <option key={r.id} value={r.id}>{r.nome}</option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="servico-distribuir">Serviço *</label>
              <select
                id="servico-distribuir"
                className="form-select"
                value={servicoDistribuir}
                onChange={(e) => setServicoDistribuir(e.target.value)}
              >
                <option value="">Selecione o serviço...</option>
                {servicos.map((s) => (
                  <option key={s.id} value={s.id}>{s.nome}</option>
                ))}
              </select>
              <small style={{ display: "block", marginTop: "0.25rem", color: "var(--gray-500)" }}>
                Esse serviço será aplicado a todos os protocolos selecionados.
              </small>
            </div>

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setModalDistribuir(false)} disabled={distribuindo}>
                Cancelar
              </button>
              <button className="btn btn-primary"
                style={{ background: "linear-gradient(135deg, #6366f1, #4f46e5)" }}
                onClick={distribuirSelecionados}
                disabled={distribuindo || !registradorEscolhido || !servicoDistribuir}>
                {distribuindo ? "⏳ Distribuindo..." : "📤 Confirmar Distribuição"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function formatarDataHora(valor) {
  if (!valor) return "";
  const d = new Date(valor);
  if (isNaN(d)) return "";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatarData(valor) {
  if (!valor) return "";
  const [a, m, d] = String(valor).slice(0, 10).split("-");
  return a && m && d ? `${d}/${m}/${a}` : "";
}

function CardProtocolo({ p, selecionado, onToggle, onPuxar }) {
  const cfg = PRIORIDADE_CONFIG[p.prioridade] || PRIORIDADE_CONFIG[2];
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const entrada = new Date(p.data_entrada); entrada.setHours(0, 0, 0, 0);
  const diasNaFila = Math.ceil((hoje - entrada) / (1000 * 60 * 60 * 24));
  const criadoEm = formatarDataHora(p.created_at) || formatarData(p.data_entrada);
  // Protocolos antigos/importados podem não ter registro CRIACAO no histórico:
  // nesse caso mostramos quem colocou na fila (responsável atual).
  const criadoPor = p.criado_por_nome || p.responsavel_nome || "";

  return (
    <div onClick={onToggle} style={{
      border: `1px solid ${selecionado ? "#10b981" : p.prioridade === 3 ? "var(--red-300)" : "var(--gray-200)"}`,
      borderLeft: `4px solid ${selecionado ? "#10b981" : cfg.cor}`,
      borderRadius: 12, padding: "1rem 1.25rem",
      background: selecionado ? "var(--green-50)" : p.prioridade === 3 ? "var(--red-50)" : "var(--cor-superficie)",
      cursor: "pointer", transition: "all 0.15s",
      display: "flex", alignItems: "center", gap: "1rem",
      boxShadow: selecionado ? "0 0 0 2px #10b98140" : "none",
    }}>
      {/* Checkbox visual */}
      <div style={{
        width: 22, height: 22, borderRadius: 6, flexShrink: 0,
        border: `2px solid ${selecionado ? "#10b981" : "var(--gray-300)"}`,
        background: selecionado ? "#10b981" : "var(--cor-superficie)",
        display: "flex", alignItems: "center", justifyContent: "center",
        fontSize: 13, color: "white", fontWeight: 700,
      }}>
        {selecionado && "✓"}
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.625rem", marginBottom: 3 }}>
          <strong style={{ fontSize: 15, color: "var(--gray-800)" }}>#{p.numero}</strong>
          <span style={{ padding: "0.15rem 0.5rem", borderRadius: 99, background: cfg.bg, color: cfg.cor, fontSize: 11, fontWeight: 700 }}>
            {cfg.emoji} {cfg.label}
          </span>
          {diasNaFila > 0 && (
            <span style={{ fontSize: 11, color: diasNaFila >= 2 ? "var(--red-600-texto)" : "var(--amber-600-texto)", fontWeight: 600 }}>
              ⏱ {diasNaFila}d na fila
            </span>
          )}
        </div>
        <div style={{ fontSize: 13, color: "var(--slate-500)" }}>{p.servico_nome}</div>
        {(criadoEm || criadoPor) && (
          <div style={{ fontSize: 12, color: "var(--slate-400)", marginTop: 2 }}>
            📅 Criado{criadoEm && <> em <strong style={{ color: "var(--slate-500)", fontWeight: 600 }}>{criadoEm}</strong></>}
            {criadoPor && <> por <strong style={{ color: "var(--slate-500)", fontWeight: 600 }}>{criadoPor}</strong></>}
          </div>
        )}
        {p.nome_cliente && <div style={{ fontSize: 13, color: "var(--gray-700)", fontWeight: 500, marginTop: 2 }}>👤 {p.nome_cliente}</div>}
        {p.observacoes && (
          <div style={{ fontSize: 12, color: "var(--slate-400)", marginTop: 2, fontStyle: "italic", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {p.observacoes}
          </div>
        )}
      </div>

      <button className="btn btn-primary"
        style={{ whiteSpace: "nowrap", fontSize: 13, background: "linear-gradient(135deg,#f59e0b,#d97706)", flexShrink: 0 }}
        onClick={(e) => { e.stopPropagation(); onPuxar(); }}>
        📥 Puxar
      </button>
    </div>
  );
}
