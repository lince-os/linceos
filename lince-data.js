/* lince-data.js — camada de dados compartilhada do LinceAcad
 *
 * Substitui, aos poucos, as ações do Code.gs (Apps Script). Cada função daqui tem o MESMO
 * contrato (entrada e saída) da ação equivalente do Code.gs, então as telas não mudam:
 * só o callApi de cada página passa a perguntar "isso já migrou?" antes de chamar o Apps Script.
 *
 * Segurança: nenhuma senha/token trafega nos campos. Quem decide é o RLS do Supabase
 * (is_admin() nas policies admin_full_*, leitura pública só do que está ativo).
 *
 * Uso na página (depois de criar o cliente Supabase `sb`):
 *   const lince = LinceData.create(sb);
 *   async function callApi(action, data){
 *     if (lince.handles(action)) return lince.call(action, data);
 *     ... fetch do Code.gs como antes ...
 *   }
 *
 * Grupos migrados: projetos, novidades, formulários, recompensas, conquistas, materiais,
 * configurações do site, parceiros (leitura pública), home pública e o painel do PARCEIRO
 * (login por e-mail, vendas com desconto, histórico e oportunidades).
 */
(function (global) {
  'use strict';

  const sim = (b) => (b ? 'Sim' : 'Não');
  const nul = (v) => (v === undefined || v === null || v === '' ? null : v);

  function msgErro(err, ctx) {
    if (!err) return null;
    const code = err.code || '';
    const texto = err.message || String(err);
    if (code === '23505') return (ctx && ctx.duplicado) || 'Já existe um registro com esse nome.';
    if (code === '23503') return (ctx && ctx.fk) || 'Registro em uso ou referência inexistente.';
    if (code === '42501' || /row-level security|permission denied/i.test(texto)) {
      return 'Acesso negado. Entre novamente como administrador.';
    }
    return texto;
  }

  function create(sb) {
    /* ---------- conversores: linha do banco -> formato legado que as telas já esperam ---------- */
    const toProjeto = (p) => ({ ID: p.id, Titulo: p.titulo, Icone: p.icone || '', Descricao: p.descricao || '', Local: p.local || '', Horario: p.horario || '', Imagem1: p.imagem1 || '', Imagem2: p.imagem2 || '', Ativo: sim(p.ativo) });
    const toNovidade = (n) => ({ ID: n.id, Icone: n.icone || '', Data: n.data || '', Titulo: n.titulo, Texto: n.texto || '', Ativo: sim(n.ativo) });
    const toFormulario = (f) => ({ ID: f.id, Titulo: f.titulo, Ativo: sim(f.ativo), Destaque: sim(f.destaque) });
    const toRecompensa = (r) => ({ ID: r.id, Titulo: r.titulo, Descricao: r.descricao || '', Custo: r.custo, Imagem_URL: r.imagem_url || '', Ativo: sim(r.ativo) });
    const toConquista = (c) => ({ ID: c.id, Titulo: c.titulo, Icone: c.icone || '', Tipo: c.tipo, Valor: c.valor, Ativo: sim(c.ativo), Raridade: c.raridade || '' });
    const toMaterial = (m) => ({ Nome: m.nome, Icone: m.icone || '', Cor: m.cor || '', Ordem: m.ordem, Ativo: sim(m.ativo) });

    /* ---------- helpers ---------- */
    async function ler(tabela, filtro, ordem) {
      let q = sb.from(tabela).select('*');
      if (filtro) q = filtro(q);
      if (ordem) q = q.order(ordem);
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    }
    // INSERT: a RLS recusa com erro. Devolve o id gerado pelo banco.
    async function inserir(tabela, linha, ctx) {
      const { data, error } = await sb.from(tabela).insert(linha).select().single();
      if (error) return { error: msgErro(error, ctx) };
      return { ok: true, id: data.id };
    }
    // UPDATE/DELETE: a RLS não dá erro, só "não acha a linha" — por isso pedimos as linhas de volta.
    async function alterar(tabela, chave, valor, campos, ctx) {
      const { data, error } = await sb.from(tabela).update(campos).eq(chave, valor).select();
      if (error) return { error: msgErro(error, ctx) };
      if (!data || !data.length) return { error: 'Registro não encontrado ou sem permissão.' };
      return { ok: true };
    }
    async function excluir(tabela, chave, valor, ctx) {
      const { data, error } = await sb.from(tabela).delete().eq(chave, valor).select();
      if (error) return { error: msgErro(error, ctx) };
      if (!data || !data.length) return { error: 'Registro não encontrado ou sem permissão.' };
      return { ok: true };
    }
    async function alternar(tabela, id) {
      const { data, error } = await sb.rpc('toggle_ativo', { p_tabela: tabela, p_id: String(id) });
      if (error) return { error: msgErro(error) };
      return { ok: true, ativo: sim(data) };
    }

    /* ---------- leituras (admin vê tudo pela policy admin_full_*; visitante só o que está ativo) ---------- */
    const listarProjetos = async () => (await ler('projetos')).map(toProjeto);
    const listarNovidades = async () => (await ler('novidades')).map(toNovidade);
    const listarFormularios = async () => (await ler('formularios')).map(toFormulario);
    const listarRecompensas = async () => (await ler('recompensas')).map(toRecompensa);
    const listarConquistasAdmin = async () => (await ler('conquistas')).map(toConquista);
    const listarMateriais = async () => (await ler('materiais', null, 'ordem')).map(toMaterial);

    /* ---------- parceiro: o id vem da SESSÃO (current_parceiro_id), nunca do navegador ---------- */
    let pidCache = null;
    async function meuParceiroId() {
      if (pidCache) return pidCache;
      const { data, error } = await sb.rpc('current_parceiro_id');
      if (error || !data) throw new Error('Sessão inválida ou sem acesso de parceiro.');
      pidCache = data;
      return data;
    }
    const dataBR = (iso) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    const toOportunidade = (o, nome) => ({ id: o.id, parceiroId: o.id_parceiro, parceiro: nome || '', titulo: o.titulo, descricao: o.descricao || '', localizacao: o.localizacao || '', tipo: o.tipo || '', link: o.link || '', ativo: !!o.ativo, criadoEm: dataBR(o.created_at) });
    async function nomesParceiros() {
      const { data, error } = await sb.from('parceiros_publico').select('id,nome');
      if (error) throw error;
      const m = {}; (data || []).forEach((p) => { m[p.id] = p.nome; });
      return m;
    }
    const maisRecentesPrimeiro = (a, b) => String(b.created_at).localeCompare(String(a.created_at));

    const H = {
      /* ===== PROJETOS ===== */
      listProjetos: listarProjetos,
      listProjetosPublic: async () => (await ler('projetos', (q) => q.eq('ativo', true))).map(toProjeto),
      createProjeto: (b) => inserir('projetos', { titulo: b.titulo, icone: b.icone || '🔧', descricao: nul(b.descricao), local: nul(b.local), horario: nul(b.horario), imagem1: nul(b.imagem1), imagem2: nul(b.imagem2), ativo: true }),
      toggleProjetoAtivo: (b) => alternar('projetos', b.id),
      updateProjeto: (b) => alterar('projetos', 'id', b.id, { titulo: b.titulo, icone: b.icone || '🔧', descricao: nul(b.descricao), local: nul(b.local), horario: nul(b.horario), imagem1: nul(b.imagem1), imagem2: nul(b.imagem2) }),
      deleteProjeto: (b) => excluir('projetos', 'id', b.id),

      /* ===== NOVIDADES ===== */
      listNovidades: listarNovidades,
      listNovidadesPublic: async () => (await ler('novidades', (q) => q.eq('ativo', true))).map(toNovidade),
      createNovidade: (b) => inserir('novidades', { icone: b.icone || '📢', data: nul(b.data), titulo: b.titulo, texto: nul(b.texto), ativo: true }),
      toggleNovidadeAtivo: (b) => alternar('novidades', b.id),
      updateNovidade: (b) => alterar('novidades', 'id', b.id, { icone: b.icone || '📢', data: nul(b.data), titulo: b.titulo, texto: nul(b.texto) }),
      deleteNovidade: (b) => excluir('novidades', 'id', b.id),

      /* ===== FORMULÁRIOS (o banco garante um único destaque por vez) ===== */
      listFormularios: listarFormularios,
      createFormulario: (b) => inserir('formularios', { titulo: b.titulo, ativo: true, destaque: false }),
      toggleFormularioAtivo: (b) => alternar('formularios', b.id),
      setFormularioDestaque: (b) => alterar('formularios', 'id', b.id, { destaque: true }),
      getFormularioDestaque: async () => {
        const rows = await ler('formularios', (q) => q.eq('ativo', true).eq('destaque', true).limit(1));
        return rows[0] ? { id: rows[0].id, titulo: rows[0].titulo } : { id: null, titulo: null };
      },

      /* ===== RECOMPENSAS (vitrine de moedas) ===== */
      listRecompensas: listarRecompensas,
      listRecompensasPublic: async () => (await ler('recompensas', (q) => q.eq('ativo', true)))
        .map((r) => ({ id: r.id, titulo: r.titulo, descricao: r.descricao || '', custo: Number(r.custo) || 0, imagemUrl: r.imagem_url || '' })),
      createRecompensa: (b) => inserir('recompensas', { titulo: b.titulo, descricao: nul(b.descricao), custo: b.custo || 0, imagem_url: nul(b.imagemUrl), ativo: true }),
      updateRecompensa: (b) => alterar('recompensas', 'id', b.id, { titulo: b.titulo, descricao: nul(b.descricao), custo: b.custo || 0, imagem_url: nul(b.imagemUrl) }),
      toggleRecompensaAtivo: (b) => alternar('recompensas', b.id),
      deleteRecompensa: (b) => excluir('recompensas', 'id', b.id),

      /* ===== CONQUISTAS ===== */
      listConquistasAdmin: listarConquistasAdmin,
      listConquistas: async () => {
        const [materiais, conquistas] = await Promise.all([ler('materiais'), ler('conquistas', (q) => q.eq('ativo', true))]);
        return conquistas.map((c) => {
          const mat = materiais.find((m) => m.nome === c.raridade);
          return { id: c.id, titulo: c.titulo, icone: c.icone || '', tipo: c.tipo, valor: Number(c.valor) || 0, raridade: c.raridade || '', raridadeCor: mat ? (mat.cor || '') : '#8A6431', raridadeIcone: mat ? (mat.icone || '') : '' };
        });
      },
      createConquista: (b) => inserir('conquistas', { titulo: b.titulo, icone: b.icone || '🏆', tipo: b.tipo, valor: b.valor || 0, raridade: b.raridade || 'bronze', ativo: true }, { fk: 'Esse elemento (raridade) não existe. Cadastre-o primeiro em Elementos.' }),
      updateConquista: (b) => alterar('conquistas', 'id', b.id, { titulo: b.titulo, icone: b.icone || '🏆', tipo: b.tipo, valor: b.valor || 0, raridade: b.raridade || 'bronze' }, { fk: 'Esse elemento (raridade) não existe. Cadastre-o primeiro em Elementos.' }),
      toggleConquistaAtivo: (b) => alternar('conquistas', b.id),
      deleteConquista: (b) => excluir('conquistas', 'id', b.id),

      /* ===== MATERIAIS / ELEMENTOS (raridades das conquistas) ===== */
      listMateriais: listarMateriais,
      listMateriaisPublic: async () => (await ler('materiais', (q) => q.eq('ativo', true), 'ordem'))
        .map((m) => ({ nome: m.nome, icone: m.icone || '', cor: m.cor || '', ordem: Number(m.ordem) || 0 })),
      createMaterial: (b) => {
        const nome = String(b.nome || '').trim();
        if (!nome) return { error: 'Nome do elemento é obrigatório' };
        return inserir('materiais', { nome, icone: b.icone || '⭐', cor: b.cor || '#D98E3B', ordem: b.ordem || 1, ativo: true }, { duplicado: 'Já existe um elemento com esse nome' }).then((r) => (r.error ? r : { ok: true }));
      },
      // renomear propaga sozinho pras conquistas (FK com ON UPDATE CASCADE)
      updateMaterial: (b) => alterar('materiais', 'nome', b.nomeAntigo, { nome: b.nomeNovo, icone: b.icone || '⭐', cor: b.cor || '#D98E3B', ordem: b.ordem || 1 }, { duplicado: 'Já existe um elemento com esse nome' }),
      toggleMaterialAtivo: (b) => alternar('materiais', b.nome),
      // excluir em uso é barrado pelo banco (FK com ON DELETE RESTRICT)
      deleteMaterial: (b) => excluir('materiais', 'nome', String(b.nome || '').trim(), { fk: 'Esse elemento está em uso por uma ou mais conquistas. Edite ou exclua essas conquistas primeiro.' }),

      /* ===== CONFIGURAÇÃO DO SITE ===== */
      getConfigSite: async () => {
        const obj = {};
        (await ler('config_site')).forEach((r) => { obj[r.chave] = r.valor; });
        return obj;
      },
      setConfigSite: async (b) => {
        const linhas = Object.keys(b.valores || {}).map((chave) => ({ chave, valor: b.valores[chave] }));
        if (!linhas.length) return { ok: true };
        const { error } = await sb.from('config_site').upsert(linhas, { onConflict: 'chave' });
        return error ? { error: msgErro(error) } : { ok: true };
      },

      /* ===== PARCEIRO ===== */
      // Vincula (se for a primeira vez) e confere o acesso — a função do banco exige e-mail confirmado.
      partnerVerifySession: async () => {
        const { data, error } = await sb.rpc('link_or_verify_parceiro');
        pidCache = null;
        return error ? { error: msgErro(error) } : data;
      },
      verifyStudentParceiro: async (b) => { const { data, error } = await sb.rpc('verificar_aluno_parceiro', { p_id: String(b.id || '').trim() }); return error ? { error: msgErro(error) } : data; },
      registerSale: async (b) => {
        const { data, error } = await sb.rpc('registrar_venda', { p_aluno_id: String(b.studentId || ''), p_valor_original: Number(b.valorOriginal), p_desconto_pct: b.descontoPct == null ? null : Number(b.descontoPct) });
        return error ? { error: msgErro(error) } : data;
      },
      getPartnerHistory: async () => { const { data, error } = await sb.rpc('historico_vendas_parceiro'); return error ? { error: msgErro(error) } : data; },
      listOportunidadesParceiro: async () => {
        const pid = await meuParceiroId();
        const [rows, nomes] = await Promise.all([ler('oportunidades', (q) => q.eq('id_parceiro', pid)), nomesParceiros()]);
        return rows.sort(maisRecentesPrimeiro).map((o) => toOportunidade(o, nomes[o.id_parceiro]));
      },
      createOportunidade: async (b) => {
        const titulo = String(b.titulo || '').trim();
        if (!titulo) return { error: 'Título da vaga é obrigatório.' };
        const pid = await meuParceiroId();
        return inserir('oportunidades', { id_parceiro: pid, titulo, descricao: nul(b.descricao), localizacao: nul(b.localizacao), tipo: nul(b.tipo), link: nul(b.link), ativo: true });
      },
      toggleOportunidadeAtivo: (b) => alternar('oportunidades', b.id),
      deleteOportunidade: (b) => excluir('oportunidades', 'id', b.id),
      listOportunidadesPublic: async () => {
        const [rows, nomes] = await Promise.all([ler('oportunidades', (q) => q.eq('ativo', true)), nomesParceiros()]);
        return rows.sort(maisRecentesPrimeiro).map((o) => toOportunidade(o, nomes[o.id_parceiro]));
      },

      /* ===== PÚBLICO ===== */
      listPartnersPublic: async () => {
        const { data, error } = await sb.from('parceiros_publico').select('id,nome,endereco,desconto');
        if (error) throw error;
        return (data || []).map((p) => ({ id: p.id, nome: p.nome, endereco: p.endereco || '', desconto: p.desconto }));
      },
    };

    // Home pública = composição das leituras acima (mesmo formato do Code.gs)
    H.getHomeData = async () => {
      const [config, projetos, parceiros, novidades, formularioDestaque] = await Promise.all([
        H.getConfigSite(), H.listProjetosPublic(), H.listPartnersPublic(), H.listNovidadesPublic(), H.getFormularioDestaque(),
      ]);
      return { config, projetos, parceiros, novidades, formularioDestaque };
    };

    return {
      handlers: H,
      handles: (action) => Object.prototype.hasOwnProperty.call(H, action),
      call: async (action, body) => {
        try { return await H[action](body || {}); }
        catch (e) { return { error: msgErro(e) || 'Erro inesperado.' }; }
      },
      // As seis listas do painel admin que antes vinham dentro do getAdminDashboardData.
      adminListas: async () => {
        const [conquistas, projetos, novidades, formularios, recompensas, materiais] = await Promise.all([
          listarConquistasAdmin(), listarProjetos(), listarNovidades(), listarFormularios(), listarRecompensas(), listarMateriais(),
        ]);
        return { conquistas, projetos, novidades, formularios, recompensas, materiais };
      },
    };
  }

  global.LinceData = { create };
})(window);
