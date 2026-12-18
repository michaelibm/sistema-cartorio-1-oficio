import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getEncaminhamentosAtendimento, getFilaConferencia } from '../services/api';
import { obterTema, alternarTema } from '../utils/tema';

const CARGOS_DEVOLUCAO = ['Atendente', 'Supervisor', 'Coordenador'];
const CARGOS_CONFERENCIA = ['Supervisor', 'Coordenador', 'Registrador'];

function Sidebar({ usuario, onLogout, onToggle }) {
  const location = useLocation();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [pendentesDevolucao, setPendentesDevolucao] = useState(0);
  const [conferencia, setConferencia] = useState({ total: 0, atrasados: 0 });
  const [tema, setTema] = useState(obterTema);
  // A tela do Atendente ainda não tem tema escuro: o botão só aparece para os demais cargos.
  const podeTrocarTema = usuario?.cargo !== 'Atendente';
  const temaEscuro = tema === 'escuro';

  // Comunica ao componente pai quando o estado muda
  useEffect(() => {
    if (onToggle) {
      onToggle(isCollapsed);
    }
  }, [isCollapsed, onToggle]);

  // Contador de protocolos pendentes de devolução (badge no menu)
  useEffect(() => {
    if (!CARGOS_DEVOLUCAO.includes(usuario?.cargo)) {
      setPendentesDevolucao(0);
      return;
    }

    let cancelado = false;
    const carregarContagem = async () => {
      try {
        const res = await getEncaminhamentosAtendimento('pendente');
        if (!cancelado) setPendentesDevolucao(Array.isArray(res) ? res.length : 0);
      } catch {
        // silencioso - badge apenas não atualiza neste ciclo
      }
    };

    carregarContagem();
    const intervalId = setInterval(carregarContagem, 60000);
    return () => { cancelado = true; clearInterval(intervalId); };
  }, [usuario?.cargo]);

  // Contador da Fila de Conferência (badge no menu; vermelho se houver atrasado)
  useEffect(() => {
    if (!CARGOS_CONFERENCIA.includes(usuario?.cargo)) {
      setConferencia({ total: 0, atrasados: 0 });
      return;
    }

    let cancelado = false;
    const carregarContagem = async () => {
      try {
        const res = await getFilaConferencia();
        if (!cancelado && Array.isArray(res)) {
          setConferencia({ total: res.length, atrasados: res.filter((c) => c.atrasado).length });
        }
      } catch {
        // silencioso - badge apenas não atualiza neste ciclo
      }
    };

    carregarContagem();
    const intervalId = setInterval(carregarContagem, 60000);
    return () => { cancelado = true; clearInterval(intervalId); };
  }, [usuario?.cargo]);

  // Define itens do menu com permissões
  const menuItems = [
    { path: '/', icon: '📊', label: 'Dashboard', color: '#3b82f6', roles: ['Supervisor', 'Coordenador', 'Registrador'] },
    { path: '/protocolos', icon: '📋', label: 'Protocolos', color: '#8b5cf6', roles: ['Supervisor', 'Coordenador', 'Registrador'] },
    { path: '/fila', icon: '📥', label: 'Fila de Atendimento', color: '#f59e0b', roles: ['Supervisor', 'Coordenador', 'Registrador'] },
    { path: '/fila-conferencia', icon: '🔎', label: 'Fila de Conferência', color: '#0ea5e9', roles: CARGOS_CONFERENCIA },
    { path: '/', icon: '🎫', label: 'Balcão de Atendimento', color: '#f59e0b', roles: ['Atendente'] },
    { path: '/devolucao', icon: '↩️', label: 'Devolução', color: '#1d4ed8', roles: ['Atendente', 'Supervisor', 'Coordenador'] },
    { path: '/servicos', icon: '⚙️', label: 'Tipos de Serviço', color: '#10b981', roles: ['Supervisor', 'Coordenador'] },
    { path: '/usucapiao', icon: '🏡', label: 'Usucapião', color: '#6366f1', roles: ['Supervisor', 'Coordenador', 'Registrador'] },
    { path: '/minha-produtividade', icon: '⚡', label: 'Minha Produtividade', color: '#f59e0b', roles: ['Registrador'] },
    { path: '/historico', icon: '📜', label: 'Histórico', color: '#10b981', roles: ['Supervisor', 'Coordenador', 'Registrador'] },
    { path: '/relatorios', icon: '📈', label: 'Relatórios', color: '#06b6d4', roles: ['Supervisor', 'Coordenador'] },
    { path: '/funcionarios', icon: '👥', label: 'Funcionários', color: '#f59e0b', roles: ['Supervisor'] },
    { path: '/configuracoes', icon: '🔧', label: 'Configurações', color: '#ec4899', roles: ['Supervisor'] },
  ];

  // Filtra itens baseado no cargo do usuário
  const filteredMenuItems = menuItems.filter(item => 
    item.roles.includes(usuario?.cargo || 'Supervisor')
  );

  const isActive = (path) => location.pathname === path;

  return (
    <div style={{
      width: isCollapsed ? '80px' : '280px',
      height: '100vh',
      background: 'linear-gradient(180deg, var(--cor-superficie) 0%, var(--slate-50) 100%)',
      display: 'flex',
      flexDirection: 'column',
      position: 'fixed',
      left: 0,
      top: 0,
      boxShadow: '2px 0 16px rgba(0, 0, 0, 0.06)',
      zIndex: 1000,
      borderRight: '1px solid var(--slate-200)',
      transition: 'width 0.3s ease'
    }}>
      {/* Logo/Header */}
      <div style={{
        padding: isCollapsed ? '1.5rem 0.75rem' : '2rem 1.5rem 1.5rem',
        borderBottom: '1px solid var(--slate-200)',
        position: 'relative'
      }}>
        {/* Botão de Recolher */}
        <button
          onClick={() => setIsCollapsed(!isCollapsed)}
          style={{
            position: 'absolute',
            right: '-12px',
            top: '2rem',
            width: '24px',
            height: '24px',
            borderRadius: '50%',
            background: 'var(--cor-superficie)',
            border: '2px solid var(--slate-200)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            transition: 'all 0.2s ease',
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.1)',
            zIndex: 10
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.borderColor = '#3b82f6';
            e.currentTarget.style.transform = 'scale(1.1)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = 'var(--slate-200)';
            e.currentTarget.style.transform = 'scale(1)';
          }}
        >
          <span style={{
            fontSize: '0.75rem',
            transform: isCollapsed ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 0.3s ease'
          }}>
            ◀
          </span>
        </button>

        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '1rem',
          marginBottom: '0.5rem',
          justifyContent: 'center'
        }}>
          <h1 style={{
            fontSize: isCollapsed ? '1rem' : '1.375rem',
            fontWeight: '700',
            color: 'var(--slate-800)',
            margin: 0,
            lineHeight: 1.2,
            transition: 'font-size 0.3s ease'
          }}>
            {isCollapsed ? 'Á5' : 'Águia 5.0'}
          </h1>
        </div>
      </div>

      {/* Menu Items */}
      <nav style={{
        flex: 1,
        padding: isCollapsed ? '1rem 0.5rem' : '1.5rem 1rem',
        overflowY: 'auto',
        overflowX: 'hidden'
      }}>
        {!isCollapsed && (
          <div style={{
            fontSize: '0.7rem',
            fontWeight: '700',
            color: 'var(--slate-400)',
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
            padding: '0 0.75rem',
            marginBottom: '1rem',
            opacity: isCollapsed ? 0 : 1,
            transition: 'opacity 0.3s ease'
          }}>
            NAVEGAÇÃO
          </div>
        )}

        {filteredMenuItems.map((item) => {
          const active = isActive(item.path);
          const ehConferencia = item.path === '/fila-conferencia';
          const badgeCount = item.path === '/devolucao'
            ? pendentesDevolucao
            : ehConferencia ? conferencia.total : 0;
          // Conferência: vermelho só quando há protocolo atrasado; senão azul.
          const badgeCor = ehConferencia && conferencia.atrasados === 0 ? '#0ea5e9' : '#ef4444';

          return (
            <Link
              key={item.path}
              to={item.path}
              title={isCollapsed ? item.label : ''}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: isCollapsed ? 'center' : 'flex-start',
                gap: '0.875rem',
                padding: isCollapsed ? '0.875rem' : '0.875rem 1rem',
                marginBottom: '0.375rem',
                borderRadius: '12px',
                textDecoration: 'none',
                color: active ? 'var(--slate-800)' : 'var(--slate-500)',
                background: active ? 'var(--slate-100)' : 'transparent',
                border: active ? '1px solid var(--slate-200)' : '1px solid transparent',
                transition: 'all 0.2s ease',
                fontWeight: active ? '600' : '500',
                fontSize: '0.9375rem',
                position: 'relative'
              }}
              onMouseEnter={(e) => {
                if (!active) {
                  e.currentTarget.style.background = 'var(--slate-50)';
                  e.currentTarget.style.color = 'var(--slate-700)';
                }
              }}
              onMouseLeave={(e) => {
                if (!active) {
                  e.currentTarget.style.background = 'transparent';
                  e.currentTarget.style.color = 'var(--slate-500)';
                }
              }}
            >
              <span style={{
                fontSize: '1.375rem',
                lineHeight: 1,
                opacity: active ? 1 : 0.85,
                position: 'relative'
              }}>
                {item.icon}
                {isCollapsed && badgeCount > 0 && (
                  <span style={{
                    position: 'absolute',
                    top: '-6px',
                    right: '-8px',
                    minWidth: '16px',
                    height: '16px',
                    padding: '0 3px',
                    borderRadius: '999px',
                    background: badgeCor,
                    color: 'white',
                    fontSize: '0.625rem',
                    fontWeight: '700',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    lineHeight: 1
                  }}>
                    {badgeCount > 99 ? '99+' : badgeCount}
                  </span>
                )}
              </span>

              {!isCollapsed && (
                <>
                  <span style={{
                    flex: 1,
                    opacity: isCollapsed ? 0 : 1,
                    transition: 'opacity 0.3s ease'
                  }}>
                    {item.label}
                  </span>

                  {badgeCount > 0 && (
                    <span style={{
                      minWidth: '20px',
                      height: '20px',
                      padding: '0 6px',
                      borderRadius: '999px',
                      background: badgeCor,
                      color: 'white',
                      fontSize: '0.75rem',
                      fontWeight: '700',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      lineHeight: 1
                    }}>
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </span>
                  )}

                  {active && (
                    <div style={{
                      width: '6px',
                      height: '6px',
                      borderRadius: '50%',
                      background: item.color,
                      boxShadow: `0 0 8px ${item.color}80`
                    }} />
                  )}
                </>
              )}

              {/* Indicador quando recolhido */}
              {isCollapsed && active && (
                <div style={{
                  position: 'absolute',
                  left: '4px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  width: '4px',
                  height: '24px',
                  borderRadius: '2px',
                  background: item.color,
                }} />
              )}
            </Link>
          );
        })}
      </nav>

      {/* User Profile */}
      <div style={{
        padding: isCollapsed ? '1rem 0.75rem' : '1.5rem',
        borderTop: '1px solid var(--slate-200)',
        background: 'var(--gray-50)'
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.875rem',
          marginBottom: '1rem',
          justifyContent: isCollapsed ? 'center' : 'flex-start'
        }}>
          <div style={{
            width: '44px',
            height: '44px',
            borderRadius: '12px',
            background: 'linear-gradient(135deg,rgb(119, 118, 116) 0%,rgb(17, 49, 177) 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '1.125rem',
            fontWeight: '700',
            color: 'white',
            boxShadow: '0 4px 12px rgba(245, 158, 11, 0.25)',
            flexShrink: 0
          }}>
            {usuario?.nome?.charAt(0)?.toUpperCase() || 'A'}
          </div>
          
          {!isCollapsed && (
            <div style={{ 
              flex: 1, 
              minWidth: 0,
              opacity: isCollapsed ? 0 : 1,
              transition: 'opacity 0.3s ease'
            }}>
              <div style={{
                fontSize: '0.9375rem',
                fontWeight: '600',
                color: 'var(--slate-800)',
                marginBottom: '0.25rem',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap'
              }}>
                {usuario?.nome || 'Administrador'}
              </div>
              <div style={{
                fontSize: '0.75rem',
                color: 'var(--slate-500)',
                fontWeight: '500'
              }}>
                {usuario?.cargo || 'Supervisor'}
              </div>
            </div>
          )}
        </div>

        {podeTrocarTema && (
          <button
            type="button"
            className="btn-tema-sidebar"
            onClick={() => setTema(alternarTema())}
            aria-label={temaEscuro ? 'Mudar para o tema claro' : 'Mudar para o tema escuro'}
            title={temaEscuro ? 'Tema claro' : 'Tema escuro'}
            style={{
              width: '100%',
              padding: '0.75rem 1rem',
              marginBottom: '0.625rem',
              background: 'var(--cor-superficie)',
              color: 'var(--slate-700)',
              border: '1px solid var(--slate-300)',
              borderRadius: '10px',
              fontSize: '0.9375rem',
              fontWeight: '600',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.5rem'
            }}
          >
            <span aria-hidden="true" style={{ fontSize: '1.125rem' }}>{temaEscuro ? '☀️' : '🌙'}</span>
            {!isCollapsed && <span>{temaEscuro ? 'Tema claro' : 'Tema escuro'}</span>}
          </button>
        )}

        <button
          onClick={onLogout}
          title={isCollapsed ? 'Sair' : ''}
          style={{
            width: '100%',
            padding: '0.75rem 1rem',
            background: 'linear-gradient(135deg,rgb(101, 99, 99) 0%,rgb(26, 53, 186) 100%)',
            color: 'white',
            border: 'none',
            borderRadius: '10px',
            fontSize: '0.9375rem',
            fontWeight: '600',
            cursor: 'pointer',
            transition: 'all 0.2s ease',
            boxShadow: '0 4px 12px rgba(239, 68, 68, 0.25)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0.5rem'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.transform = 'translateY(-2px)';
            e.currentTarget.style.boxShadow = '0 6px 16px rgba(239, 68, 68, 0.35)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.transform = 'translateY(0)';
            e.currentTarget.style.boxShadow = '0 4px 12px rgba(239, 68, 68, 0.25)';
          }}
        >
          <span style={{ fontSize: '1.125rem' }}></span>
          {!isCollapsed && <span>Sair</span>}
        </button>
      </div>
    </div>
  );
}

export default Sidebar;
