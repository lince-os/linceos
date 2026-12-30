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
 * Painel do aluno (lince.aluno): sessão Supabase + funções aluno_* do banco.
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

      /* ===== CHAMADA, ALUNOS, DESAFIOS E CONTEÚDO (instrutor da turma ou admin; as regras ficam no banco) ===== */
      listChamadasDaTurma: (b) => rpc('chamadas_listar', { p_turma: b.turma }),
      criarChamada: (b) => rpc('chamada_criar', { p_turma: b.turma, p_titulo: b.titulo || '', p_data: b.data || null }),
      getChamadaDetalhe: (b) => rpc('chamada_detalhe', { p_id: b.chamadaId }),
      salvarChamada: (b) => rpc('chamada_salvar', { p_id: b.chamadaId, p_presencas: b.presencas || [] }),
      excluirChamada: (b) => rpc('chamada_excluir', { p_id: b.chamadaId }),
      getChamadaConfig: async () => {
        const rows = await ler('config_site', (q) => q.in('chave', ['chamada_moedas', 'chamada_xp']));
        const m = {}; rows.forEach((r) => { m[r.chave] = r.valor; });
        const num = (v, padrao) => (v === undefined || v === null || String(v).trim() === '' || isNaN(Number(v)) ? padrao : Number(v));
        return { moedas: num(m.chamada_moedas, 5), xp: num(m.chamada_xp, 2) };
      },
      salvarChamadaConfig: async (b) => {
        const linhas = [
          { chave: 'chamada_moedas', valor: String(Math.max(0, Math.floor(Number(b.moedas) || 0))) },
          { chave: 'chamada_xp', valor: String(Math.max(0, Math.floor(Number(b.xp) || 0))) },
        ];
        const { error } = await sb.from('config_site').upsert(linhas, { onConflict: 'chave' });
        return error ? { error: msgErro(error) } : { ok: true };
      },
      /* ===== ALUNOS, FICHA E RESGATES (painel admin, por instituição) ===== */
      listStudents: (b) => rpc('admin_listar_alunos', { p_tenant: b.tenantId }),
      createStudent: (b) => rpc('admin_criar_aluno', { p_tenant: b.tenantId, p_nome_social: b.nomeSocial, p_nome_completo: b.nomeCompleto || '', p_nascimento: b.dataNascimento || '', p_turma: b.turma || '' }),
      getFichaAluno: (b) => rpc('admin_ficha_aluno', { p_id: b.id }),
      atualizarFichaAluno: (b) => rpc('admin_atualizar_ficha', { p_id: b.id, p_dados: {
        nomeSocial: b.nomeSocial, nomeCompleto: b.nomeCompleto, dataNascimento: b.dataNascimento, telefone: b.telefone, email: b.email,
        endereco: b.endereco, serieEscolar: b.serieEscolar, tipoEscola: b.tipoEscola, situacaoEscolar: b.situacaoEscolar, observacoes: b.observacoes } }),
      addResponsavel: (b) => rpc('admin_add_responsavel', { p_aluno: b.alunoId, p_nome: b.nome, p_parentesco: b.parentesco || '', p_telefone: b.telefone || '', p_email: b.email || '' }),
      deleteResponsavel: (b) => rpc('admin_del_responsavel', { p_row: b.row }),
      addMatricula: (b) => rpc('admin_add_matricula', { p_aluno: b.alunoId, p_curso: b.curso, p_turma: b.turma || '', p_inicio: b.dataInicio || '', p_termino: b.dataTermino || '', p_status: b.status || 'Ativo' }),
      deleteMatricula: (b) => rpc('admin_del_matricula', { p_row: b.row }),
      salvarFichaCamposOrdem: (b) => rpc('admin_ficha_campos_ordem', { p_tenant: b.tenantId, p_ordem: b.ordem }),
      /* ===== PARCEIROS E PAINEL INICIAL (painel admin, por instituição) ===== */
      createPartner: (b) => rpc('admin_salvar_parceiro', { p_tenant: b.tenantId, p_id: null, p_nome: b.nome, p_endereco: b.endereco || '', p_desconto: Number(b.desconto) || 0, p_email: b.email || '' }),
      updatePartner: (b) => rpc('admin_salvar_parceiro', { p_tenant: b.tenantId, p_id: b.id, p_nome: b.nome, p_endereco: b.endereco || '', p_desconto: Number(b.desconto) || 0, p_email: b.email || '' }),
      deletePartner: (b) => rpc('admin_excluir_parceiro', { p_id: b.id }),
      listPartnerAccess: async (b) => { const l = await rpc('admin_parceiros_acesso', { p_tenant: b.tenantId }); return Array.isArray(l) ? { lista: l } : l; },
      setPartnerAccess: (b) => rpc('admin_parceiro_set_acesso', { p_id: b.id, p_liberado: !!b.liberado }),
      getAdminDashboardData: async (b) => {
        const [extra, parceiros, conquistas, projetos, novidades, formularios, recompensas, materiais] = await Promise.all([
          rpc('admin_painel_extra', { p_tenant: b.tenantId }), rpc('admin_listar_parceiros', { p_tenant: b.tenantId }),
          listarConquistasAdmin(), listarProjetos(), listarNovidades(), listarFormularios(), listarRecompensas(), listarMateriais(),
        ]);
        if (extra && extra.error) return { error: extra.error };
        const listaParceiros = Array.isArray(parceiros) ? parceiros : [];
        // alunos, resgates, cursos, turmas e equipe são carregados à parte pelo próprio painel
        return {
          overview: { totalAlunos: 0, alunosAtivos: 0, alunosInativos: 0, totalParceiros: listaParceiros.length, totalVendas: (extra && extra.totalVendas) || 0, totalInstrutores: 0 },
          parceiros: listaParceiros, aniversariantes: (extra && extra.aniversariantes) || [],
          conquistas, projetos, novidades, formularios, recompensas, materiais,
        };
      },
      uploadDocumento: async (b) => {
        if (!b.base64 || !b.fileName || !b.alunoId) return { error: 'Arquivo inválido' };
        if (b.base64.length > 14000000) return { error: 'Arquivo muito grande (máx. ~10MB)' };
        const url = await enviarArquivo('documentos/' + b.alunoId + '/' + novoUuid() + '-' + nomeArquivoSeguro(b.fileName), base64ParaBlob(b.base64, b.mimeType), b.mimeType);
        return rpc('admin_set_documento', { p_aluno: b.alunoId, p_tipo: b.tipo === 'responsavel' ? 'responsavel' : 'aluno', p_row: b.row || null, p_url: url, p_nome: b.fileName });
      },
      listTodosResgatesAdmin: (b) => rpc('admin_listar_resgates', { p_tenant: b.tenantId, p_somente_pendentes: false }),
      listResgatesPendentes: (b) => rpc('admin_listar_resgates', { p_tenant: b.tenantId, p_somente_pendentes: true }),
      marcarResgateEntregue: (b) => rpc('admin_resgate_entregar', { p_aluno: b.alunoId, p_recompensa: b.recompensaId }),
      deleteResgateAdmin: (b) => rpc('admin_resgate_excluir', { p_linha: b.linha }),
      incrementProjeto: (b) => rpc('instr_incrementar_projeto', { p_id: b.id, p_delta: b.delta == null ? 1 : Number(b.delta) }),
      toggleStatus: (b) => rpc('instr_alternar_status', { p_id: b.id }),
      adjustRewards: (b) => rpc('instr_ajustar_recompensas', { p_id: b.id, p_moedas: Number(b.moedas) || 0, p_xp: Number(b.xp) || 0 }),
      resetarSenhaAluno: async () => ({ error: 'Os alunos agora entram com e-mail ou Google. Para trocar a senha, o próprio aluno usa "Recuperar acesso" na tela de login.' }),
      listStudentsForInstructor: () => rpc('instr_listar_alunos'),
      getInstructorDashboardData: () => rpc('instr_dashboard'),
      listDesafiosAdmin: () => rpc('desafios_listar'),
      listDesafiosInstrutor: () => rpc('desafios_listar'),
      getDesafioFull: (b) => rpc('desafio_completo', { p_id: b.desafioId }),
      createQuiz: (b) => rpc('quiz_criar', { p: b }),
      createTarefa: (b) => rpc('tarefa_criar', { p: b }),
      updateDesafio: (b) => rpc('desafio_atualizar', { p: b }),
      toggleDesafioAtivo: (b) => rpc('desafio_alternar', { p_id: b.id }),
      deleteDesafio: (b) => rpc('desafio_excluir', { p_id: b.id }),
      vincularQuizComponente: (b) => rpc('desafio_vincular_componente', { p_quiz_id: b.quizId, p_componente_id: b.componenteId || '' }),
      avaliarResposta: (b) => rpc('resposta_avaliar', { p_aluno: b.alunoId, p_desafio: b.desafioId, p_moedas: Number(b.moedas) || 0, p_xp: Number(b.xp) || 0 }),
      createDisciplina: (b) => rpc('disciplina_criar', { p: b }),
      updateDisciplina: (b) => rpc('disciplina_atualizar', { p: b }),
      toggleDisciplinaAtivo: (b) => rpc('disciplina_alternar', { p_id: b.id }),
      deleteDisciplina: (b) => rpc('disciplina_excluir', { p_id: b.id }),
      createComponente: (b) => rpc('componente_criar', { p: b }),
      updateComponente: (b) => rpc('componente_atualizar', { p: b }),
      toggleComponenteAtivo: (b) => rpc('componente_alternar', { p_id: b.id }),
      deleteComponente: (b) => rpc('componente_excluir', { p_id: b.id }),
      listComponentesTodosPublic: async () => {
        const rows = await ler('componentes', (q) => q.eq('ativo', true));
        return rows.map((c) => ({ id: c.id, nome: c.nome, disciplina: c.disciplina }));
      },
      listQuizzesTodosPublic: async () => {
        const rows = await ler('desafios', (q) => q.eq('tipo', 'Quiz').eq('ativo', true));
        return rows.map((d) => ({ id: d.id, titulo: d.titulo, turma: Array.isArray(d.turma) ? d.turma.join(',') : '', componenteId: d.componente_id || '' }));
      },
      /* arquivos: direto pro Storage com a sessão (instrutor/admin); sem Apps Script */
      uploadDesafioImage: async (b) => {
        const url = await enviarArquivo('desafios/' + novoUuid() + '.jpg', await dataUrlParaBlob(b.imageBase64), 'image/jpeg');
        return { ok: true, url };
      },
      uploadImagemConteudo: async (b) => {
        const blob = await dataUrlParaBlob(b.imageBase64);
        if (blob.size > 8 * 1024 * 1024) return { error: 'Imagem muito grande (máximo 8 MB).' };
        const tipo = b.mimeType || blob.type || 'image/jpeg';
        const ext = tipo.indexOf('png') > -1 ? '.png' : (tipo.indexOf('webp') > -1 ? '.webp' : '.jpg');
        return { ok: true, url: await enviarArquivo('conteudo/' + novoUuid() + ext, blob, tipo) };
      },
      uploadVideoConteudo: async (b) => {
        const blob = await dataUrlParaBlob(b.videoBase64);
        if (blob.size > 45 * 1024 * 1024) return { error: 'Vídeo muito grande (máximo aproximado de 45 MB). Prefira enviar um link (ex: YouTube) para vídeos maiores.' };
        const tipo = b.mimeType || blob.type || 'video/mp4';
        const ext = tipo.indexOf('webm') > -1 ? '.webm' : (tipo.indexOf('quicktime') > -1 ? '.mov' : '.mp4');
        return { ok: true, url: await enviarArquivo('videos/' + novoUuid() + ext, blob, tipo) };
      },
      uploadIcone: async (b) => {
        const blob = await dataUrlParaBlob(b.imageBase64);
        const tipo = b.mimeType || blob.type || 'image/svg+xml';
        const ext = tipo.indexOf('svg') > -1 ? '.svg' : (tipo.indexOf('png') > -1 ? '.png' : '.jpg');
        return { ok: true, url: await enviarArquivo('icones/' + novoUuid() + ext, blob, tipo) };
      },
      /* IA (Edge Function do Supabase) */
      gerarSlidesComponenteIA: (b) => chamarIA('gerarSlidesComponenteIA', b),
      gerarQuizIA: (b) => chamarIA('gerarQuizIA', b),
      gerarDesafioIA: (b) => chamarIA('gerarDesafioIA', b),

      /* ===== CHECK-IN DIÁRIO (bônus configurável pelo admin) ===== */
      getCheckinConfig: async () => {
        const rows = await ler('config_site', (q) => q.in('chave', ['checkin_moedas', 'checkin_xp']));
        const m = {}; rows.forEach((r) => { m[r.chave] = r.valor; });
        const num = (v, padrao) => (v === undefined || v === null || String(v).trim() === '' || isNaN(Number(v)) ? padrao : Number(v));
        return { moedas: num(m.checkin_moedas, 5), xp: num(m.checkin_xp, 1) };
      },
      salvarCheckinConfig: async (b) => {
        const linhas = [
          { chave: 'checkin_moedas', valor: String(Math.max(0, Math.floor(Number(b.moedas) || 0))) },
          { chave: 'checkin_xp', valor: String(Math.max(0, Math.floor(Number(b.xp) || 0))) },
        ];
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

    /* ================= PAINEL DO ALUNO =================
     * Tudo roda pela SESSÃO do Supabase: quem é o aluno vem do login (nunca de um ID digitado) e
     * as regras (moedas, XP, check-in, correção do quiz, resgates) ficam em funções do banco.
     * Fica num "namespace" próprio (lince.aluno) para não se misturar com os outros painéis. */
    const BUCKET = 'uploads';
    async function chamarIA(action, body) {
      const { password, instructorId, token, ...resto } = body || {};
      const { data, error } = await sb.functions.invoke('gerar-conteudo-ia', { body: Object.assign({ action }, resto) });
      if (error) return { error: msgErroAluno(error) };
      return data;
    }

    let alunoIdCache = null;
    function msgErroAluno(err) {
      const texto = (err && err.message) || String(err || '');
      if ((err && err.code === '42501') || /JWT|not authenticated|permission denied|row-level security/i.test(texto)) {
        return 'Sua sessão expirou ou não tem permissão. Entre novamente.';
      }
      return texto || 'Erro inesperado.';
    }
    async function rpc(fn, args) {
      const { data, error } = await sb.rpc(fn, args || {});
      return error ? { error: msgErroAluno(error) } : data;
    }
    async function meuAlunoId() {
      if (alunoIdCache) return alunoIdCache;
      const { data, error } = await sb.rpc('aluno_atual_id');
      if (error || !data) throw new Error('Essa conta ainda não está vinculada a nenhum aluno.');
      alunoIdCache = data;
      return data;
    }
    const novoUuid = () => (global.crypto && global.crypto.randomUUID ? global.crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    const nomeArquivoSeguro = (n) => String(n || 'arquivo').replace(/[^a-zA-Z0-9.\-_]/g, '_');
    async function dataUrlParaBlob(dataUrl) { return (await fetch(dataUrl)).blob(); }
    function base64ParaBlob(b64, tipo) {
      const bin = atob(b64); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: tipo || 'application/octet-stream' });
    }
    async function enviarArquivo(caminho, blob, tipo) {
      const { error } = await sb.storage.from(BUCKET).upload(caminho, blob, { contentType: tipo || 'application/octet-stream', upsert: true });
      if (error) throw error;
      return sb.storage.from(BUCKET).getPublicUrl(caminho).data.publicUrl;
    }
    const toDisciplina = (d) => ({ ID: d.id, Nome: d.nome, Curso: d.curso, Imagem_URL: d.imagem_url || '', Video_URL: d.video_url || '', Descricao: d.descricao || '', Ativo: sim(d.ativo) });
    const toComponente = (c) => {
      const slides = Array.isArray(c.slides_json) && c.slides_json.length ? c.slides_json : [{ descricao: c.descricao || '', detalhes: c.detalhes || '', imagemUrl: c.imagem_url || '' }];
      return { ID: c.id, Disciplina: c.disciplina, Nome: c.nome, Imagem_URL: c.imagem_url || '', Descricao: c.descricao || '', Detalhes: c.detalhes || '', Ativo: sim(c.ativo), Slides_JSON: JSON.stringify(slides), slides };
    };

    const A = {
      /* dados e presença */
      verifyStudent: () => rpc('aluno_painel_dados'),
      alunoLoginPorSessao: () => rpc('aluno_painel_dados'),
      heartbeat: () => rpc('aluno_heartbeat'),
      studentLogout: () => rpc('aluno_saiu'),
      checkinAluno: () => rpc('aluno_checkin'),
      getFrequenciaAluno: () => rpc('aluno_frequencia'),
      getStudentHistory: () => rpc('aluno_historico_compras'),
      getRanking: (b) => rpc('aluno_ranking', { p_turma: b.turma || null }),
      /* aulas, quizzes e desafios */
      getMapaAulas: (b) => rpc('aluno_mapa_aulas', { p_disciplina: b.disciplina }),
      listDesafios: () => rpc('aluno_listar_desafios'),
      getDesafioQuestions: (b) => rpc('aluno_perguntas', { p_desafio_id: b.desafioId }),
      submitDesafioAnswers: (b) => rpc('aluno_enviar_quiz', { p_desafio_id: b.desafioId, p_respostas: b.respostas || [] }),
      submitTarefaResposta: (b) => rpc('aluno_enviar_tarefa', { p_desafio_id: b.desafioId, p_texto: b.texto || '', p_imagem_url: b.imagemUrl || '' }),
      listDisciplinasPublic: async (b) => {
        let q = sb.from('disciplinas').select('*').eq('ativo', true);
        if (b && b.curso) q = q.eq('curso', b.curso);
        const { data, error } = await q;
        if (error) throw error;
        return (data || []).map(toDisciplina);
      },
      listComponentesPublic: async (b) => {
        const { data, error } = await sb.from('componentes').select('*').eq('ativo', true).eq('disciplina', b.disciplina).order('ordem', { nullsFirst: false }).order('created_at');
        if (error) throw error;
        return (data || []).map(toComponente);
      },
      listQuizzesPorComponente: async (b) => {
        if (!b.componenteId) return [];
        const { data, error } = await sb.from('desafios').select('id,titulo,moedas,xp,premio').eq('componente_id', b.componenteId).eq('ativo', true).eq('tipo', 'Quiz');
        if (error) throw error;
        return (data || []).map((d) => ({ id: d.id, titulo: d.titulo, moedas: Number(d.moedas) || 0, xp: Number(d.xp) || 0, premio: d.premio || '' }));
      },
      /* loja */
      resgatarRecompensa: (b) => rpc('aluno_resgatar', { p_recompensa_id: b.recompensaId }),
      listMeusResgates: () => rpc('aluno_meus_resgates'),
      /* ficha */
      getFichaAlunoSelf: () => rpc('aluno_ficha'),
      atualizarFichaAlunoSelf: (b) => rpc('aluno_atualizar_ficha', { p_dados: b }),
      addResponsavelSelf: (b) => rpc('aluno_add_responsavel', { p_nome: b.nome || '', p_parentesco: b.parentesco || '', p_telefone: b.telefone || '', p_email: b.email || '' }),
      deleteResponsavelSelf: (b) => rpc('aluno_del_responsavel', { p_row: b.row }),
      /* arquivos: vão direto pro Storage com a sessão do aluno; o banco só confere e guarda o endereço */
      uploadPhoto: async (b) => {
        const id = await meuAlunoId();
        const url = await enviarArquivo('fotos-alunos/' + id + '.jpg', await dataUrlParaBlob(b.imageBase64), 'image/jpeg');
        return rpc('aluno_set_foto', { p_url: url + '?t=' + Date.now() });
      },
      uploadRespostaImage: async (b) => {
        const id = await meuAlunoId();
        const url = await enviarArquivo('respostas/' + id + '/' + novoUuid() + '.jpg', await dataUrlParaBlob(b.imageBase64), 'image/jpeg');
        return { ok: true, url };
      },
      uploadDocumento: async (b) => {
        if (!b.base64 || !b.fileName) return { error: 'Arquivo inválido' };
        if (b.base64.length > 14000000) return { error: 'Arquivo muito grande (máx. ~10MB)' };
        const id = await meuAlunoId();
        const url = await enviarArquivo('documentos/' + id + '/' + novoUuid() + '-' + nomeArquivoSeguro(b.fileName), base64ParaBlob(b.base64, b.mimeType), b.mimeType);
        return rpc('aluno_set_documento', { p_tipo: b.tipo === 'responsavel' ? 'responsavel' : 'aluno', p_row: b.row || null, p_url: url, p_nome: b.fileName });
      },
      /* senha: agora é a senha da conta (Supabase) */
      alterarSenhaAluno: async (b) => {
        const nova = String(b.senhaNova || '');
        if (nova.length < 6) return { error: 'A nova senha precisa ter pelo menos 6 caracteres.' };
        const { error } = await sb.auth.updateUser({ password: nova });
        return error ? { error: msgErroAluno(error) } : { ok: true };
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
      aluno: {
        handles: (action) => Object.prototype.hasOwnProperty.call(A, action),
        call: async (action, body) => {
          try { return await A[action](body || {}); }
          catch (e) { return { error: msgErroAluno(e) }; }
        },
      },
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
