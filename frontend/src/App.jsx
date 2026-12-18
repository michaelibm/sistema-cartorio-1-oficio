import React, { useState, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';

import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Protocolos from './pages/Protocolos';
import Servicos from './pages/Servicos';
import Funcionarios from './pages/Funcionarios';
import Relatorios from './pages/Relatorios';
import Configuracoes from './pages/Configuracoes';
import Painel from './pages/Painel';
import FilaAtendimento from './pages/FilaAtendimento';
import FilaRegistrador from './pages/FilaRegistrador';
import FilaConferencia from './pages/FilaConferencia';
import Devolucao from './pages/Devolucao';
import Historico from './pages/Historico';
import Usucapiao from './pages/Usucapiao';
import MinhaProductividade from './pages/MinhaProductividade';

import Sidebar from './components/Sidebar';
import './styles/App.css';

// Telas que ainda não têm tema escuro: ficam sempre no claro, mesmo com o escuro ligado.
// (O Atendente e o Login também ficam no claro; ver App abaixo.)
const ROTAS_SO_TEMA_CLARO = ['/servicos', '/funcionarios', '/relatorios', '/configuracoes', '/painel'];

// Área principal do usuário não-Atendente. Fica dentro do Router para ler a rota atual.
function AreaPrincipal({ usuario, sidebarCollapsed }) {
  const { pathname } = useLocation();
  const rota = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const soClaro = ROTAS_SO_TEMA_CLARO.includes(rota);

  return (
    <main
      className={`main-content ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}
      data-tema={soClaro ? 'claro' : undefined}
    >
      <Routes>
        <Route path="/" element={<Dashboard usuario={usuario} />} />
        <Route path="/protocolos" element={<Protocolos usuario={usuario} />} />
        <Route path="/fila" element={<FilaRegistrador usuario={usuario} />} />
        <Route path="/fila-conferencia" element={<FilaConferencia usuario={usuario} />} />
        <Route path="/devolucao" element={<Devolucao usuario={usuario} />} />
        <Route path="/servicos" element={<Servicos usuario={usuario} />} />
        <Route path="/funcionarios" element={<Funcionarios usuario={usuario} />} />
        <Route path="/historico" element={<Historico usuario={usuario} />} />
        <Route path="/usucapiao" element={<Usucapiao usuario={usuario} />} />
        <Route path="/minha-produtividade" element={<MinhaProductividade usuario={usuario} />} />
        <Route path="/relatorios" element={<Relatorios usuario={usuario} />} />
        <Route path="/configuracoes" element={<Configuracoes usuario={usuario} />} />
        <Route path="/painel" element={<Painel />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </main>
  );
}

function App() {
  const [usuario, setUsuario] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('token');
    const usuarioSalvo = localStorage.getItem('usuario');

    if (token && usuarioSalvo) {
      try {
        setUsuario(JSON.parse(usuarioSalvo));
      } catch {
        localStorage.removeItem('usuario');
        localStorage.removeItem('token');
      }
    }
    setLoading(false);
  }, []);

  const handleLogin = (token, usuarioData) => {
    localStorage.setItem('token', token);
    localStorage.setItem('usuario', JSON.stringify(usuarioData));
    setUsuario(usuarioData);
  };

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('usuario');
    setUsuario(null);
  };

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="loading-spinner"></div>
      </div>
    );
  }

  // Rota pública - sem login
  if (window.location.pathname === '/painel') {
    return (
      <div data-tema="claro" style={{ minHeight: '100vh' }}>
        <Router>
          <Routes>
            <Route path="/painel" element={<Painel />} />
          </Routes>
        </Router>
      </div>
    );
  }

  if (!usuario) {
    return (
      <div data-tema="claro" style={{ minHeight: '100vh' }}>
        <Login onLogin={handleLogin} />
      </div>
    );
  }

  // Atendente: tela exclusiva do balcão
  if (usuario.cargo === 'Atendente') {
    return (
      <Router>
        <div className="app" data-tema="claro">
          <Sidebar usuario={usuario} onLogout={handleLogout} onToggle={setSidebarCollapsed} />
          <main className={`main-content ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
            <Routes>
              <Route path="/" element={<FilaAtendimento usuario={usuario} />} />
              <Route path="/devolucao" element={<Devolucao usuario={usuario} />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
        </div>
      </Router>
    );
  }

  return (
    <Router>
      <div className="app">
        <Sidebar 
          usuario={usuario} 
          onLogout={handleLogout}
          onToggle={setSidebarCollapsed}
        />
        <AreaPrincipal usuario={usuario} sidebarCollapsed={sidebarCollapsed} />
      </div>
    </Router>
  );
}

export default App;
