import React, { useEffect, useState, useCallback } from "react";
import { getFilaConferencia, puxarConferencia, getServicos, getFuncionarios } from "../services/api";
import "./Protocolos.css";

const FUSO = "America/Manaus";
const QUATRO_HORAS = 4 * 60 * 60 * 1000;

function formatarDataHora(valor) {
  if (!valor) return "";
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("pt-BR", {
    timeZone: FUSO, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

// "3h 20min" / "45min" a partir de uma duração em ms (sempre positiva).
function formatarDuracao(ms) {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (h === 0) return `${min}min`;
  return min === 0 ? `${h}h` : `${h}h ${min}min`;
}

// Situação do prazo de 24h úteis, a partir de prazo_limite (instante absoluto).
function situacaoPrazo(prazoLimite, agora = Date.now()) {
  const restante = new Date(prazoLimite).getTime() - agora;
  if (Number.isNaN(restante)) return { tipo: "normal", texto: "" };
  if (restante < 0) {
    return { tipo: "atrasado", texto: `🔴 Atrasado há ${formatarDuracao(-restante)}` };
  }
  return {
    tipo: restante < QUATRO_HORAS ? "alerta" : "normal",
    texto: `⏱ Restam ${formatarDuracao(restante)}`,
  };
}

export default function FilaConferencia({ usuario }) {
  const ehRegistrador = usuario?.cargo === "Registrador";
  const podeDistribuir = usuario?.cargo === "Supervisor" || usuario?.cargo === "Coordenador";

  const [fila, setFila] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busca, setBusca] = useState("");
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");
  const [agora, setAgora] = useState(Date.now());
  const [servicos, setServicos] = useState([]);
  const [registradores, setRegistradores] = useState([]);
  const [selecionados, setSelecionados] = useState(new Set());

  // Puxar (Registrador)
  const [modalPuxar, setModalPuxar] = useState(null);
  const [servicoEscolhido, setServicoEscolhido] = useState("");
  const [puxando, setPuxando] = useState(false);

  // Distribuir (Supervisor/Coordenador)
  const [modalDistribuir, setModalDistribuir] = useState(false);
  const [registradorEscolhido, setRegistradorEscolhido] = useState("");
  const [servicoDistribuir, setServicoDistribuir] = useState("");
  const [distribuindo, setDistribuindo] = useState(false);
  const [resultadoDistribuicao, setResultadoDistribuicao] = useState(null);

  const carregar = useCallback(async () => {
    try {
      const res = await getFilaConferencia();
      setFila(Array.isArray(res) ? res : []);
      setErro("");
    } catch (e) {
      setErro(e?.message || "Erro ao carregar a Fila de Conferência");
    } finally {
      setLoading(false);
      setAgora(Date.now());
    }
  }, []);

  useEffect(() => {
    carregar();
    const interval = setInterval(carregar, 30000);
    return () => clearInterval(interval);
  }, [carregar]);

  useEffect(() => {
    getServicos()
      .then((res) => setServicos(Array.isArray(res) ? res.filter((s) => s.ativo !== false) : []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!podeDistribuir) return;
    getFuncionarios()
      .then((res) => setRegistradores(Array.isArray(res) ? res.filter((f) => f.cargo === "Registrador" && f.ativo) : []))
      .catch(() => {});
  }, [podeDistribuir]);

  const toggleSelecionado = (id) => {
    setSelecionados((prev) => {
      const novo = new Set(prev);
      if (novo.has(id)) novo.delete(id); else novo.add(id);
      return novo;
    });
  };

  const puxarUm = async () => {
    if (!modalPuxar || !servicoEscolhido) return;
    setPuxando(true);
    setErro(""); setSucesso("");
    try {
      await puxarConferencia(modalPuxar.conferencia_id, { servico_id: Number(servicoEscolhido) });
      setSucesso(`✅ Protocolo #${modalPuxar.numero} puxado! Acesse Protocolos para trabalhar.`);
      setTimeout(() => setSucesso(""), 7000);
    } catch (e) {
      setErro(e?.message || `Erro ao puxar o protocolo #${modalPuxar.numero}`);
    } finally {
      setModalPuxar(null);
      setServicoEscolhido("");
      setPuxando(false);
      await carregar();
    }
  };

  const distribuirSelecionados = async () => {
    if (!registradorEscolhido || !servicoDistribuir) return;
    setDistribuindo(true);
    setErro(""); setSucesso("");
    const distribuidos = [];
    const recusados = [];
    for (const conferenciaId of selecionados) {
      const item = fila.find((c) => c.conferencia_id === conferenciaId);
      try {
        await puxarConferencia(conferenciaId, {
          servico_id: Number(servicoDistribuir),
          novo_responsavel_id: Number(registradorEscolhido),
        });
        distribuidos.push(item?.numero || conferenciaId);
      } catch (e) {
        recusados.push({ numero: item?.numero || conferenciaId, motivo: e?.message || "erro desconhecido" });
      }
    }
    setResultadoDistribuicao({
      nome: registradores.find((r) => String(r.id) === String(registradorEscolhido))?.nome || "registrador",
      distribuidos,
      recusados,
    });
    setSelecionados(new Set());
    setModalDistribuir(false);
    setRegistradorEscolhido("");
    setServicoDistribuir("");
    setDistribuindo(false);
    await carregar();
  };

  const filaFiltrada = busca.trim()
    ? fila.filter((c) => String(c.numero).toLowerCase().includes(busca.trim().toLowerCase()))
    : fila;
  const estaAtrasado = (c) => new Date(c.prazo_limite).getTime() < agora;
  const atrasados = filaFiltrada.filter(estaAtrasado);
  const noPrazo = filaFiltrada.filter((c) => !estaAtrasado(c));

  const renderCard = (c) => (
    <CardConferencia
      key={c.conferencia_id}
      c={c}
      agora={agora}
      ehRegistrador={ehRegistrador}
      podeDistribuir={podeDistribuir}
      selecionado={selecionados.has(c.conferencia_id)}
      onToggle={() => toggleSelecionado(c.conferencia_id)}
      onPuxar={() => { setServicoEscolhido(""); setModalPuxar(c); }}
    />
  );

  return (
    <div className="protocolos-container">
      <div className="protocolos-header">
        <h1 className="protocolos-title">🔎 Fila de Conferência</h1>
        <p className="protocolos-subtitle">
          Protocolos concluídos aguardando conferência por outro registrador (limite de 24 horas úteis)
        </p>
      </div>

      {erro && <div className="alert-moderno alert-error-moderno" style={{ marginBottom: "1rem" }}>{erro}</div>}
      {sucesso && (
        <div className="alert-moderno" style={{ background: "var(--green-50)", color: "var(--emerald-800)", border: "1px solid var(--emerald-100)", marginBottom: "1rem" }}>
          {sucesso}
        </div>
      )}
      {resultadoDistribuicao && (
        <div className="alert-moderno" style={{ background: "var(--slate-50)", color: "var(--gray-800)", border: "1px solid var(--slate-200)", marginBottom: "1rem" }}>
          <div>
            ✅ {resultadoDistribuicao.distribuidos.length} protocolo(s) distribuído(s) para {resultadoDistribuicao.nome}.
            {resultadoDistribuicao.recusados.length > 0 && (
              <> ⚠️ {resultadoDistribuicao.recusados.length} recusado(s):</>
            )}
          </div>
          {resultadoDistribuicao.recusados.length > 0 && (
            <ul style={{ margin: "0.5rem 0 0 1.25rem", fontSize: 13, color: "var(--red-700)" }}>
              {resultadoDistribuicao.recusados.map((r) => (
                <li key={r.numero}>#{r.numero}: {r.motivo}</li>
              ))}
            </ul>
          )}
          <button
            onClick={() => setResultadoDistribuicao(null)}
            style={{ marginTop: "0.5rem", fontSize: 12, color: "var(--slate-500)", background: "none", border: "none", cursor: "pointer", padding: 0 }}
          >
            Fechar aviso
          </button>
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
            {busca ? ` de ${fila.length}` : ""} na conferência
            {selecionados.size > 0 && (
              <> · <strong style={{ color: "var(--sky-700)" }}>{selecionados.size}</strong> selecionado(s)</>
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
              onClick={() => { setRegistradorEscolhido(""); setServicoDistribuir(""); setModalDistribuir(true); }}
              disabled={distribuindo}>
              📤 Distribuir {selecionados.size} protocolo(s)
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
          <div style={{ color: "var(--slate-500)" }}>Nenhum protocolo aguardando conferência.</div>
        </div>
      ) : (
        <>
          {atrasados.length > 0 && (
            <div style={{ marginBottom: "1.5rem" }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "var(--red-600-texto)", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: "0.75rem" }}>
                🔴 ATRASADOS ({atrasados.length})
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
                {atrasados.map(renderCard)}
              </div>
            </div>
          )}

          {noPrazo.length > 0 && (
            <div>
              {atrasados.length > 0 && (
                <div style={{ fontSize: 12, fontWeight: 700, color: "var(--slate-500)", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: "0.75rem" }}>
                  NO PRAZO ({noPrazo.length})
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
                {noPrazo.map(renderCard)}
              </div>
            </div>
          )}
        </>
      )}

      {/* Modal Puxar (Registrador) */}
      {modalPuxar && (
        <div className="modal-overlay" onClick={() => setModalPuxar(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div style={{ textAlign: "center", marginBottom: "1rem" }}>
              <span style={{ fontSize: "3rem" }}>🔎</span>
            </div>
            <h2 style={{ textAlign: "center", marginBottom: "0.5rem" }}>Puxar para Conferência</h2>
            <p style={{ textAlign: "center", color: "var(--slate-500)", fontSize: 14, marginBottom: "1.25rem" }}>
              Protocolo <strong>#{modalPuxar.numero}</strong>
              <br />Vai para <strong>Em andamento</strong> na sua lista.
            </p>

            <div className="form-group">
              <label htmlFor="servico-conferencia">Serviço que você irá realizar *</label>
              <select
                id="servico-conferencia"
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

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setModalPuxar(null)} disabled={puxando}>Cancelar</button>
              <button className="btn btn-primary"
                style={{ background: "linear-gradient(135deg, #0ea5e9, #0369a1)" }}
                onClick={puxarUm}
                disabled={puxando || !servicoEscolhido}>
                {puxando ? "⏳ Puxando..." : "🔎 Confirmar e Puxar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Distribuir (Supervisor/Coordenador) */}
      {modalDistribuir && (
        <div className="modal-overlay" onClick={() => setModalDistribuir(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div style={{ textAlign: "center", marginBottom: "1rem" }}>
              <span style={{ fontSize: "3rem" }}>📤</span>
            </div>
            <h2 style={{ textAlign: "center", marginBottom: "0.5rem" }}>Distribuir Conferências</h2>
            <p style={{ textAlign: "center", color: "var(--slate-500)", fontSize: 14, marginBottom: "1.25rem" }}>
              Você vai distribuir <strong>{selecionados.size} protocolo(s)</strong> para um registrador.
              Quem executou o protocolo não pode conferi-lo: esses serão recusados.
            </p>

            <div className="form-group">
              <label htmlFor="registrador-conferencia">Registrador *</label>
              <select
                id="registrador-conferencia"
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
              <label htmlFor="servico-distribuir-conferencia">Serviço *</label>
              <select
                id="servico-distribuir-conferencia"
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

const CORES_SLA = {
  normal:   { cor: "var(--sky-700)", bg: "var(--sky-100)" },
  alerta:   { cor: "var(--amber-700)", bg: "var(--amber-100)" },
  atrasado: { cor: "var(--red-700)", bg: "var(--red-100)" },
};

function CardConferencia({ c, agora, ehRegistrador, podeDistribuir, selecionado, onToggle, onPuxar }) {
  const sla = situacaoPrazo(c.prazo_limite, agora);
  const cores = CORES_SLA[sla.tipo];
  const atrasado = sla.tipo === "atrasado";
  const bloqueado = ehRegistrador && c.pode_puxar === false;

  return (
    <div
      onClick={podeDistribuir ? onToggle : undefined}
      style={{
        border: `1px solid ${selecionado ? "#6366f1" : atrasado ? "var(--red-300)" : "var(--gray-200)"}`,
        borderLeft: `4px solid ${selecionado ? "#6366f1" : atrasado ? "#dc2626" : sla.tipo === "alerta" ? "#f59e0b" : "#0ea5e9"}`,
        borderRadius: 12, padding: "1rem 1.25rem",
        background: selecionado ? "var(--indigo-50)" : atrasado ? "var(--red-50)" : "var(--cor-superficie)",
        cursor: podeDistribuir ? "pointer" : "default", transition: "all 0.15s",
        display: "flex", alignItems: "center", gap: "1rem",
        boxShadow: selecionado ? "0 0 0 2px #6366f140" : "none",
      }}
    >
      {podeDistribuir && (
        <div style={{
          width: 22, height: 22, borderRadius: 6, flexShrink: 0,
          border: `2px solid ${selecionado ? "#6366f1" : "var(--gray-300)"}`,
          background: selecionado ? "#6366f1" : "var(--cor-superficie)",
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: 13, color: "white", fontWeight: 700,
        }}>
          {selecionado && "✓"}
        </div>
      )}

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.625rem", marginBottom: 3 }}>
          <strong style={{ fontSize: 15, color: "var(--gray-800)" }}>#{c.numero}</strong>
          <span style={{ padding: "0.15rem 0.5rem", borderRadius: 99, background: cores.bg, color: cores.cor, fontSize: 11, fontWeight: 700 }}>
            {sla.texto}
          </span>
        </div>
        <div style={{ fontSize: 13, color: "var(--slate-500)" }}>{c.servico_nome}</div>
        <div style={{ fontSize: 12, color: "var(--slate-400)", marginTop: 2 }}>
          👤 Executado por <strong style={{ color: "var(--slate-500)", fontWeight: 600 }}>{c.executado_por_nome || "—"}</strong>
          {" · "}📅 Enviado em <strong style={{ color: "var(--slate-500)", fontWeight: 600 }}>{formatarDataHora(c.enviado_em)}</strong>
          {" · "}⏳ Limite <strong style={{ color: "var(--slate-500)", fontWeight: 600 }}>{formatarDataHora(c.prazo_limite)}</strong>
        </div>
        {c.observacoes && (
          <div style={{ fontSize: 12, color: "var(--slate-400)", marginTop: 2, fontStyle: "italic", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {c.observacoes}
          </div>
        )}
      </div>

      {ehRegistrador && (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, flexShrink: 0 }}>
          <button className="btn btn-primary"
            style={{ whiteSpace: "nowrap", fontSize: 13, background: "linear-gradient(135deg,#0ea5e9,#0369a1)", opacity: bloqueado ? 0.5 : 1 }}
            disabled={bloqueado}
            onClick={(e) => { e.stopPropagation(); onPuxar(); }}>
            🔎 Puxar
          </button>
          {bloqueado && (
            <span style={{ fontSize: 11, color: "var(--amber-700)" }}>Você executou este protocolo</span>
          )}
        </div>
      )}
    </div>
  );
}
