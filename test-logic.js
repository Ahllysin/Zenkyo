// Testes leves para a lógica pura de index.html (sem dependências
// externas — nada de jsdom). Usa o harness em sandbox-harness.js, que roda o próprio
// <script> do site dentro de um vm.Context do Node com um "stub silencioso" no lugar
// de document/window, só pra deixar o carregamento inicial (loadState -> render)
// terminar sem estourar erro. As funções de lógica que a gente quer testar
// (getAbilityUnlocks, ensureTierListIntegrity, moveTierItem, etc.) são declarações
// `function` no topo do arquivo, então continuam acessíveis de fora via
// vm.runInContext mesmo depois — só `const`/`let` de módulo é que não dá pra ler
// direto (mas ainda dá pra CHAMAR funções que os usam por dentro).
//
// Rodar: node test-logic.js

const assert = require('assert');
const { loadApp, evalIn, runIn } = require('./sandbox-harness');

let passed = 0, failed = 0;
async function test(name, fn){
  try{
    await fn();
    passed++;
    console.log(`  ok  - ${name}`);
  }catch(e){
    failed++;
    console.log(`FAIL  - ${name}`);
    console.log(`        ${e.message}`);
  }
}

async function main(){
  console.log('Carregando index.html num sandbox isolado...');
  const sandbox = await loadApp();

  console.log('\n[ability progression / getAbilityUnlocks]');

  await test('getAbilityUnlocks retorna dados pra um personagem real (Goku)', () => {
    const r = evalIn(sandbox, "getAbilityUnlocks('Goku', 10)");
    assert.ok(r, 'esperava um objeto de volta, veio null/undefined');
    assert.ok(Array.isArray(r.groups) && r.groups.length > 0, 'esperava r.groups não vazio');
  });

  await test('habilidade só vira MAX a partir de ★3 Azul (nível 8), não antes', () => {
    const raw = evalIn(sandbox, "ABILITY_PROGRESSION['Goku']");
    const lvl7 = evalIn(sandbox, "getAbilityUnlocks('Goku', 7)");
    const lvl8 = evalIn(sandbox, "getAbilityUnlocks('Goku', 8)");
    assert.strictEqual(lvl7.habilidade.nome, raw.habilidade.base.nome, 'nível 7 deveria continuar na base');
    assert.strictEqual(lvl8.habilidade.nome, raw.habilidade.max.nome, 'nível 8 deveria virar MAX');
  });

  await test('suprema segue base -> MAX (★5 dourada) -> SMAX (★5 azul/nível 10)', () => {
    const raw = evalIn(sandbox, "ABILITY_PROGRESSION['Goku']");
    assert.strictEqual(evalIn(sandbox, "getAbilityUnlocks('Goku', 4).suprema.nome"), raw.suprema.base.nome);
    assert.strictEqual(evalIn(sandbox, "getAbilityUnlocks('Goku', 5).suprema.nome"), raw.suprema.max.nome);
    assert.strictEqual(evalIn(sandbox, "getAbilityUnlocks('Goku', 10).suprema.nome"), raw.suprema.smax.nome);
  });

  await test('Passiva (Padrão): toda tier sem dado capturado cai em "Ativar" (nenhuma é upgrade de outra)', () => {
    const r = evalIn(sandbox, "getAbilityUnlocks('Goku', 10)");
    const grupo = r.groups.find(g => g.title === 'Passiva (Padrão)');
    assert.ok(grupo, 'esperava existir o grupo "Passiva (Padrão)"');
    assert.ok(grupo.tiers.every(t => t.fallbackTipo === 'Ativar'), 'toda tier desse grupo deveria ter fallbackTipo Ativar');
  });

  await test('Passiva Única: primeira tier é "Ativar", segunda (upgrade) é "Despertar"', () => {
    const r = evalIn(sandbox, "getAbilityUnlocks('Goku', 10)");
    const grupo = r.groups.find(g => g.title === 'Passiva Única');
    assert.ok(grupo, 'esperava existir o grupo "Passiva Única"');
    assert.strictEqual(grupo.tiers[0].fallbackTipo, 'Ativar');
    assert.strictEqual(grupo.tiers[1].fallbackTipo, 'Despertar');
  });

  console.log('\n[storage shim]');

  await test('window.storage existe e é substituído por localStorage quando não há um pré-existente', () => {
    assert.strictEqual(evalIn(sandbox, "typeof window.storage.get"), 'function');
    assert.strictEqual(evalIn(sandbox, "typeof window.storage.set"), 'function');
  });

  await test('window.storage.set/get faz round-trip via localStorage', async () => {
    runIn(sandbox, "window.storage.set('probe', 'hello-world')");
    const rawStored = evalIn(sandbox, "localStorage.getItem('kiai_probe')");
    assert.strictEqual(rawStored, 'hello-world');

    runIn(sandbox, "window.__testGetResult = undefined; window.storage.get('probe').then(r => { window.__testGetResult = r; });");
    await new Promise(r => setTimeout(r, 20));
    assert.deepStrictEqual(evalIn(sandbox, "window.__testGetResult"), { value: 'hello-world' });
  });

  await test('window.storage.get de uma chave inexistente resolve null', async () => {
    runIn(sandbox, "window.__testMissing = 'not-set'; window.storage.get('chave_que_nao_existe_xyz').then(r => { window.__testMissing = r; });");
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(evalIn(sandbox, "window.__testMissing"), null);
  });

  await test('não sobrescreve um window.storage já injetado pelo ambiente de hospedagem', async () => {
    const marker = {
      async get(){ return { value: 'veio-do-ambiente' }; },
      async set(){},
    };
    const sandbox2 = await loadApp(marker);
    runIn(sandbox2, "window.__hostCheck = undefined; window.storage.get('qualquer').then(r => { window.__hostCheck = r; });");
    await new Promise(r => setTimeout(r, 20));
    assert.deepStrictEqual(evalIn(sandbox2, "window.__hostCheck"), { value: 'veio-do-ambiente' });
  });

  console.log('\n[tier list]');

  await test('tier list nova começa com 5 ranks e todo personagem em "unranked"', () => {
    const info = evalIn(sandbox, "({tiersCount: state.tierList.tiers.length, unrankedCount: state.tierList.unranked.length, totalChars: state.characters.length, allTiersEmpty: state.tierList.tiers.every(t => t.items.length === 0)})");
    assert.strictEqual(info.tiersCount, 5);
    assert.strictEqual(info.unrankedCount, info.totalChars);
    assert.ok(info.allTiersEmpty, 'todo rank deveria começar vazio');
  });

  await test('moveTierItem move um personagem de "unranked" pro rank escolhido', () => {
    const before = evalIn(sandbox, "({unranked: state.tierList.unranked.length})");
    runIn(sandbox, "moveTierItem(state.characters[0].id, state.tierList.tiers[0].id)");
    const after = evalIn(sandbox, "({firstTierCount: state.tierList.tiers[0].items.length, unranked: state.tierList.unranked.length, hasIt: state.tierList.tiers[0].items.includes(state.characters[0].id)})");
    assert.strictEqual(after.firstTierCount, 1);
    assert.strictEqual(after.unranked, before.unranked - 1);
    assert.ok(after.hasIt);
  });

  await test('addTier cria um novo rank; renameTier muda o nome sem mexer nos personagens', () => {
    const countBefore = evalIn(sandbox, "state.tierList.tiers.length");
    runIn(sandbox, "addTier()");
    assert.strictEqual(evalIn(sandbox, "state.tierList.tiers.length"), countBefore + 1);

    const targetId = evalIn(sandbox, "state.tierList.tiers[0].id");
    runIn(sandbox, `renameTier(${JSON.stringify(targetId)}, 'Melhores')`);
    assert.strictEqual(evalIn(sandbox, "state.tierList.tiers[0].label"), 'Melhores');
    assert.strictEqual(evalIn(sandbox, "state.tierList.tiers[0].items.length"), 1, 'renomear não deveria alterar quem está no rank');
  });

  await test('removeTier apaga o rank mas devolve os personagens pra "unranked" (não perde ninguém)', () => {
    const targetId = evalIn(sandbox, "state.tierList.tiers[0].id");
    const itemsInTarget = evalIn(sandbox, "state.tierList.tiers[0].items.length");
    const tiersBefore = evalIn(sandbox, "state.tierList.tiers.length");
    const unrankedBefore = evalIn(sandbox, "state.tierList.unranked.length");

    runIn(sandbox, `removeTier(${JSON.stringify(targetId)})`);

    const tiersAfter = evalIn(sandbox, "state.tierList.tiers.length");
    const unrankedAfter = evalIn(sandbox, "state.tierList.unranked.length");
    assert.strictEqual(tiersAfter, tiersBefore - 1);
    assert.strictEqual(unrankedAfter, unrankedBefore + itemsInTarget);
  });

  console.log('\n[layout Kizuna: render de cada aba]');

  await test('toda aba e a ficha do personagem renderizam HTML sem estourar erro', () => {
    const out = evalIn(sandbox, `(() => {
      const r = {};
      r.chars = renderCharsTab();
      r.collection = renderCollectionTab();
      r.tierlist = renderTierListTab();
      r.combos = renderCombosTab();
      r.guias = renderGuiasTab();
      r.favs = renderFavsTab();
      const goku = state.characters.find(c => c.name === 'Goku');
      ['habilidades','comida','vinculos'].forEach(t => { state.charDetailTab = t; r['detail_'+t] = renderCharDetailPage(goku.id); });
      state.charDetailTab = 'habilidades';
      state.collection[goku.id] = {owned:true, level:7};
      r.coll_owned_card = renderCollectionCard(goku);
      delete state.collection[goku.id];
      return Object.fromEntries(Object.entries(r).map(([k,v]) => [k, typeof v === 'string' ? v.length : -1]));
    })()`);
    Object.entries(out).forEach(([k, len]) => assert.ok(len > 200, `render de "${k}" veio vazio/curto demais (${len})`));
  });

  await test('Sugestões levam o equilíbrio em conta: frente faltando aparece nas sugestões e o filtro "preenche" só mostra quem tapa o buraco', () => {
    const r = evalIn(sandbox, `(() => {
      const antes = { team: [...state.team], fill: state.recFill, mode: state.autoMode };
      const ordenados = state.characters.map(c => ({ c, p: analyzeRoles(c).pillars }))
        .filter(x => x.p.controle < 0.3 && x.p.suporte < 0.3 && x.p.dano >= 0.6).sort((a, b) => b.p.dano - a.p.dano).slice(0, 3);
      state.team = [...ordenados.map(x => x.c.id), null, null, null];
      state.autoMode = 'equilibrado';
      const faltam = missingPillars(state.team);
      const top = recommendForTeam(8, 'all');
      const fillerNoTopo = faltam.length ? top.some(x => faltam.some(k => recPreenche(x, k))) : null;
      state.recFill = faltam[0] || null;
      const f = recListaFor('all', 8);
      const todosPreenchem = f.fill ? f.recs.every(x => recPreenche(x, f.fill)) : null;
      const html = renderRecommendations();
      const out = { n: ordenados.length, faltam, fillerNoTopo, todosPreenchem, nFiltrados: f.recs.length, barra: /data-rec-fill=/.test(html) };
      state.team = antes.team; state.recFill = antes.fill; state.autoMode = antes.mode;
      return out;
    })()`);
    assert.strictEqual(r.n, 3, 'achou 3 guerreiros só de dano para montar o time de teste');
    assert.ok(r.faltam.length > 0, 'um time só de dano tem frente faltando');
    assert.strictEqual(r.fillerNoTopo, true, 'quem preenche a frente que falta entra entre as 8 primeiras sugestões');
    assert.strictEqual(r.todosPreenchem, true, 'o filtro só mostra quem preenche a frente escolhida');
    assert.ok(r.nFiltrados > 0, 'existe alguém que preenche a frente');
    assert.ok(r.barra, 'a barra "Falta na equipe" aparece com o botão de filtro');
  });

  await test('IA do montador: interpreta o pedido (principal), explica os times e cai para as regras quando a IA falha ou o limite acaba', async () => {
    runIn(sandbox, `window.__iaRes = null; (async () => {
      const antes = { sb: window.__sb, av: supabaseAvailable, off: state.iaOff, comm: state.communityLoaded };
      const principal = state.characters.find(c => c.name === 'Gogeta SS4');
      const chamadas = [];
      supabaseAvailable = true; state.communityLoaded = true; state.iaOff = false;
      window.__sb = { client: { functions: { invoke: (f, o) => {
        chamadas.push([f, o.body.acao, o.body]);
        if(o.body.acao === 'interpretar') return Promise.resolve({ data: { vazio: false, crit: { efeitos: [], papeis: ['controle'], tipos: [], generos: [], racas: [], grupos: [], afinidades: [], raridades: [], principais: [kzNome(principal.name)], excluir: {}, foco: 'equilibrado' } }, error: null });
        if(o.body.acao === 'registrar') return Promise.resolve({ data: { id: '11111111-2222-3333-4444-555555555555' }, error: null });
        const n = o.body.times.length;
        return Promise.resolve({ data: { times: Array.from({ length: n }, (_, i) => ({ titulo: 'Estilo ' + (i + 1), resumo: 'Resumo ' + (i + 1), como_jogar: 'Jogue assim', pontos_fortes: ['forte A'], pontos_fracos: ['fraco B'] })) }, error: null });
      } } } };
      await runDescribeTeam('time com Gogeta SS4 como principal');
      await new Promise(r => setTimeout(r, 200));
      const r1 = state.descRes;
      const html1 = renderDescribePanel();
      const out = {
        chamadas: chamadas.map(c => c[1]).filter(a => a !== 'registrar'), registro: (chamadas.find(c => c[1] === 'registrar') || [])[2], pedidoId: r1.pedidoId, votoHtml: /data-desc-voto="-1"/.test(html1), elenco: chamadas[0] && chamadas[0][2].elenco.length, total: state.characters.length,
        temPrincipal: r1.crit.names.includes(principal.id), principais: (r1.crit.principais || []).length, papel: r1.crit.roles.includes('controle'),
        timeTemPrincipal: r1.list.length > 0 && r1.list.every(o => o.team.includes(principal.id)),
        estado: r1.iaEstado, nIa: r1.ia && r1.ia.length, nList: r1.list.length,
        payloadPrincipal: (() => { const e = chamadas.find(c => c[1] === 'explicar'); return e ? e[2].times[0].membros.some(m => m.principal) : null; })(),
        htmlIa: /kz-ia-tag/.test(html1) && html1.includes('Resumo 1') && html1.includes('forte A'),
      };
      // limite gratuito do dia acabou: a função responde 429 com limite "diario"; o site para de chamar e usa as regras
      chamadas.length = 0;
      window.__sb = { client: { functions: { invoke: () => Promise.resolve({ data: null, error: { context: { json: () => Promise.resolve({ erro: 'limite', limite: 'diario', usar_local: true }) } } }) } } };
      await runDescribeTeam('quero um time de queimadura');
      await new Promise(r => setTimeout(r, 200));
      const r2 = state.descRes, html2 = renderDescribePanel();
      out.off = state.iaOff; out.localOk = r2.list.length > 0 && /kz-desc-exp/.test(html2) && !/kz-ia-tag/.test(html2); out.aviso = /limite gratuito/.test(html2);
      supabaseAvailable = antes.av; window.__sb = antes.sb; state.iaOff = antes.off; state.communityLoaded = antes.comm; state.descRes = null; state.descText = '';
      return out;
    })().then(v => { window.__iaRes = v; }, e => { window.__iaRes = { erro: String(e && e.stack || e) }; });`);
    for(let i = 0; i < 50 && !evalIn(sandbox, 'window.__iaRes'); i++) await new Promise(res => setTimeout(res, 100));
    const r = evalIn(sandbox, 'window.__iaRes') || {};
    assert.ok(!r.erro, r.erro);
    assert.deepStrictEqual(r.chamadas, ['interpretar', 'explicar'], 'primeiro interpreta o pedido, depois pede a explicação dos times montados');
    assert.ok(r.registro && r.registro.fonte === 'ia' && r.registro.texto === 'time com Gogeta SS4 como principal' && r.registro.entendido.length && r.registro.nTimes > 0, 'o pedido é registrado (texto, o que entendeu, fonte) sem conta nem IP');
    assert.ok(r.pedidoId && r.votoHtml, 'depois do registro aparecem os botões 👍/👎');
    assert.strictEqual(r.elenco, r.total, 'manda o elenco inteiro para a IA escolher o principal pelo nome');
    assert.ok(r.temPrincipal && r.principais === 1, 'o guerreiro principal entra obrigatório no time');
    assert.ok(r.papel, 'filtros da IA são somados ao que a leitura local entendeu');
    assert.ok(r.timeTemPrincipal, 'todas as opções montadas têm o guerreiro principal');
    assert.strictEqual(r.estado, 'ok');
    assert.strictEqual(r.nIa, r.nList, 'uma explicação da IA por time montado');
    assert.ok(r.payloadPrincipal, 'o resumo enviado marca quem é o principal');
    assert.ok(r.htmlIa, 'a explicação da IA aparece com a etiqueta IA');
    assert.strictEqual(r.off, true, 'limite diário desliga a IA nesta sessão');
    assert.ok(r.localOk, 'sem IA o montador ainda mostra os times com a explicação das regras');
    assert.ok(r.aviso, 'avisa que o limite gratuito acabou e que foi usada a leitura simples');
  });

  await test('Guias em inglês: guias-en.json tem os mesmos guias, seções e blocos do português e o leitor usa o arquivo certo por idioma', () => {
    const fs = require('fs'), path = require('path');
    const pt = JSON.parse(fs.readFileSync(path.join(__dirname, 'guias', 'guias.json'), 'utf8'));
    const en = JSON.parse(fs.readFileSync(path.join(__dirname, 'guias', 'guias-en.json'), 'utf8'));
    assert.deepStrictEqual(en.guias.map(g => g.id), pt.guias.map(g => g.id), 'mesmos guias, na mesma ordem');
    assert.deepStrictEqual(en.guias.map(g => (g.secoes || []).map(s => (s.blocos || []).map(b => b.t))), pt.guias.map(g => (g.secoes || []).map(s => (s.blocos || []).map(b => b.t))), 'mesmas seções e tipos de bloco');
    assert.strictEqual(en.edicao, '10/13/2026', 'a data da edição sai no formato do inglês');
    assert.ok(en.guias.every(g => !/[ãõç]/.test(g.titulo + g.subtitulo + g.resumo)), 'títulos, subtítulos e resumos sem português');
    const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
    assert.ok(/KZ_LANG === 'en' \? await fetch\('guias\/guias-en\.json'/.test(app) && /fetch\('guias\/guias\.json'/.test(app), 'em inglês carrega guias-en.json e, se falhar, o português');
  });

  await test('Vínculos: todo personagem do site tem a lista, os dados são coerentes e a aba renderiza cada vínculo', () => {
    const r = evalIn(sandbox, `(() => {
      const erros = [], semDados = [];
      state.characters.forEach(c => {
        const v = VINCULOS[c.name];
        if(!v || !v.lista.length){ semDados.push(c.name); return; }
        if(!v.total || !(v.total.atq > 0) || !(v.total.pv > 0)) erros.push(c.name + ': total máximo ausente');
        v.lista.forEach(b => {
          if(b.tipo === 'arma'){ if(!b.item || !['ATQ','PV'].includes(b.stat) || !(b.valor > 0)) erros.push(c.name + ': vínculo de arma incompleto (' + b.nome + ')'); return; }
          if(!['ambos','todos','sozinho'].includes(b.tipo)) erros.push(c.name + ': tipo inválido ' + b.tipo);
          if(!['ATQ','PV'].includes(b.stat) || !Array.isArray(b.niveis) || b.niveis.length !== 3 || !(b.niveis[0] <= b.niveis[1] && b.niveis[1] <= b.niveis[2] && b.niveis[2] > 0)) erros.push(c.name + ': níveis inválidos em ' + b.nome);
          if(b.tipo === 'sozinho' ? b.parceiros.length : !b.parceiros.length) erros.push(c.name + ': parceiros incoerentes em ' + b.nome);
          if(b.escalaPor && !b.parceiros.includes(b.escalaPor)) erros.push(c.name + ': quem sobe o nível não é parceiro em ' + b.nome);
        });
        state.charDetailTab = 'vinculos';
        const html = renderCharDetailPage(c.id);
        const linhas = (html.match(/class="cdp-bond-row"/g) || []).length;
        if(linhas !== v.lista.length) erros.push(c.name + ': a aba mostra ' + linhas + ' vínculos e os dados têm ' + v.lista.length);
      });
      state.charDetailTab = 'habilidades';
      return { erros, semDados };
    })()`);
    assert.deepStrictEqual(r.semDados, [], 'personagens sem vínculos: ' + r.semDados.join(', '));
    assert.deepStrictEqual(r.erros, [], r.erros.slice(0, 5).join(' | '));
  });

  await test('ficha mostra a progressão completa (base + MAX) e as Passivas do Supremo', () => {
    const html = evalIn(sandbox, "(() => { state.charDetailTab='habilidades'; return renderCharDetailPage(state.characters.find(c=>c.name==='Goku').id); })()");
    const raw = evalIn(sandbox, "ABILITY_PROGRESSION['Goku']");
    assert.ok(html.includes(raw.habilidade.base.nome), 'faltou a habilidade base');
    assert.ok(html.includes(raw.habilidade.max.nome), 'faltou a habilidade MAX');
    assert.ok(html.includes('Passivas do Supremo'), 'faltou o grupo Passivas do Supremo');
  });

  await test('Alma de Guerra: todo guerreiro tem 4 almas, a aba da ficha mostra as 4 e as habilidades mostram o Nv.1 → Nv.125', () => {
    const r = evalIn(sandbox, `(() => {
      const erros = [];
      state.characters.forEach(c => {
        const a = ALMAS[c.name];
        if(!a || a.length !== 4) { erros.push(c.name + ': ' + (a ? a.length : 0) + ' almas'); return; }
        state.charDetailTab = 'almas';
        const n = (renderCharDetailPage(c.id).match(/class="cdp-soul"/g) || []).length;
        if(n !== 4) erros.push(c.name + ': a aba mostra ' + n + ' almas');
      });
      state.charDetailTab = 'almas';
      const abre = (renderCharDetailPage(state.characters.find(c => c.name === 'Goku').id).match(/data-soul-open=/g) || []).length;
      state.soulPopup = { charId: state.characters.find(c => c.name === 'Goku').id, i: 1 };
      const linhas = (soulPopupHtml(state.soulPopup).match(/<tr><th scope="row">/g) || []).length;
      state.soulPopup = null;
      if(abre !== 4) erros.push('Goku: ' + abre + ' botões de tabela de níveis');
      if(linhas !== 21) erros.push('o popup mostra ' + linhas + ' níveis (esperado 21, do 0 ao 20)');
      state.charDetailTab = 'habilidades';
      const goku = renderCharDetailPage(state.characters.find(c => c.name === 'Goku').id);
      return { erros, niveis: /kz-nvf-niv|kz-ab-niv/.test(goku) };
    })()`);
    assert.deepStrictEqual(r.erros, [], r.erros.slice(0, 5).join(' | '));
    assert.ok(r.niveis, 'a ficha deveria mostrar o Nv.1 → Nv.125 das habilidades');
  });

  console.log('\n[efeitos de combo das Supremas]');

  await test('toda Suprema cujo texto (na versão mais forte da Ficha) menciona um efeito de combo tem esse efeito marcado em c.supreme.effects', () => {
    const SYN = {
      'Derrubar':'derrubada','Derrubado':'derrubada','Queda':'derrubada','Caído':'derrubada','Derrubada':'derrubada',
      'Repulsão':'empurrao','Recuo':'empurrao','Empurrão':'empurrao',
      'Grande Elevação':'elevacao_alta','Elevação Alta':'elevacao_alta',
      'Pequena Elevação':'elevacao_baixa','Elevação Baixa':'elevacao_baixa',
    };
    const r = evalIn(sandbox, `(() => {
      const SYN = ${JSON.stringify(SYN)};
      const keys = Object.keys(SYN).sort((a,b)=>b.length-a.length);
      const gaps = [];
      state.characters.forEach(c => {
        const p = ABILITY_PROGRESSION[c.name];
        if (!p || !p.suprema) return;
        const top = p.suprema.smax || p.suprema.max || p.suprema.base;
        const desc = (top && top.desc) || '';
        const wanted = new Set(keys.filter(k => desc.includes('['+k+']')).map(k => SYN[k]));
        const have = new Set(c.supreme.effects || []);
        [...wanted].forEach(e => { if (!have.has(e)) gaps.push(c.name + ':' + e); });
      });
      return gaps;
    })()`);
    assert.deepStrictEqual(r, [], 'personagens com efeito descrito na Suprema mas não marcado em supreme.effects: ' + r.join(', '));
  });

  console.log('\n[Simulador de combo: Ataque Comb. de Habilidade/Suprema]');

  await test('comboContinuations acha só quem tem o gatilho certo, ignora quem já é a própria origem e quem não bate', () => {
    const r = evalIn(sandbox, `(() => {
      const backupChars = state.characters, backupTeam = state.team;
      state.characters = [
        { id:'a', name:'A', tags:[], skill:{name:'Golpe A', effects:['derrubada']}, supreme:{name:'Supremo A', effects:[]}, combo:{name:'Comb A', triggers:[], effects:[]} },
        { id:'b', name:'B', tags:[], skill:{name:'Golpe B', effects:[]}, supreme:{name:'Supremo B', effects:[]}, combo:{name:'Comb B', triggers:['derrubada'], effects:[]} },
        { id:'c', name:'C', tags:[], skill:{name:'Golpe C', effects:[]}, supreme:{name:'Supremo C', effects:[]}, combo:{name:'Comb C', triggers:['empurrao'], effects:[]} },
      ];
      state.team = ['a','b','c',null,null,null];
      const skillCont = comboContinuations('a','skill').map(x=>x.char.id);
      const supremeCont = comboContinuations('a','supreme'); // supreme não causa efeito nenhum
      state.characters = backupChars; state.team = backupTeam;
      return { skillCont, supremeCont };
    })()`);
    assert.deepStrictEqual(r.skillCont, ['b'], 'só "b" tem o gatilho certo (derrubada); "c" pede empurrao e não deveria entrar');
    assert.deepStrictEqual(r.supremeCont, [], 'suprema sem efeitos não deveria continuar em ninguém');
  });

  console.log('\n[Filtro de pesquisa: tags + persegue/causa]');

  await test('matchSF: tags exigem todas as marcadas; persegue/causa aceitam qualquer uma; vazio deixa todos passarem', () => {
    const r = evalIn(sandbox, `(() => {
      const c = (tags, trig, eff) => ({ tags, combo:{ triggers:trig, effects:eff } });
      const A = c(['Guerreiro S','Artista Marcial'], ['derrubada'], ['empurrao']);
      const B = c(['Guerreiro S'], ['elevacao_baixa'], ['derrubada']);
      const f = (tags, trig, eff) => ({ tags, trig, eff });
      return {
        vazio: matchSF(A, f([],[],[])) && matchSF(B, f([],[],[])),
        duasTags: [matchSF(A, f(['Guerreiro S','Artista Marcial'],[],[])), matchSF(B, f(['Guerreiro S','Artista Marcial'],[],[]))],
        persegueQualquer: [matchSF(A, f([],['derrubada','empurrao'],[])), matchSF(B, f([],['derrubada','empurrao'],[]))],
        causa: [matchSF(A, f([],[],['derrubada'])), matchSF(B, f([],[],['derrubada']))],
        combinado: [matchSF(A, f(['Guerreiro S'],['derrubada'],['empurrao'])), matchSF(B, f(['Guerreiro S'],['derrubada'],['empurrao']))],
        contagem: sfCount(f(['a','b'],['x'],[])),
      };
    })()`);
    assert.strictEqual(r.vazio, true);
    assert.deepStrictEqual(r.duasTags, [true, false]);
    assert.deepStrictEqual(r.persegueQualquer, [true, false]);
    assert.deepStrictEqual(r.causa, [false, true]);
    assert.deepStrictEqual(r.combinado, [true, false]);
    assert.strictEqual(r.contagem, 3);
  });

  console.log('\n[Recomendações de combo]');

  await test('recommendForTeam: sugere quem puxa a cadeia, respeita a casa livre e não sugere quem não ajuda', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, skillEff, trig, eff) => ({ id, name:id.toUpperCase(), tags:[], rarity:'R', skill:{name:'S'+id, effects:skillEff}, supreme:{name:'U'+id, effects:[]}, combo:{name:'C'+id, triggers:trig, effects:eff} });
      state.characters = [
        mk('a', ['derrubada'], [], []),            // time: A causa derrubada
        mk('b', [], ['derrubada'], ['empurrao']),  // B persegue derrubada, causa empurrão
        mk('c', [], ['empurrao'], []),             // C persegue empurrão (continua depois de B)
        mk('z', [], ['elevacao_alta'], []),        // Z não encaixa em nada
      ];
      state.team = ['a', null, null, null, null, null];
      const rec = recommendForTeam(5).map(x => ({ id:x.char.id, gain:x.gain, slot:x.slot }));
      const score = comboScoreFor(state.team);
      state.team = ['a','b', null, null, null, null];
      const rec2 = recommendForTeam(5).map(x => x.char.id);
      state.characters = bk[0]; state.team = bk[1];
      return { rec, score, rec2 };
    })()`);
    assert.strictEqual(r.score, 0, 'sozinho, A não puxa ninguém');
    assert.deepStrictEqual(r.rec.map(x=>x.id), ['b'], 'só B ajuda de cara (C só serve depois de B; Z nunca)');
    assert.strictEqual(r.rec[0].gain, 1);
    assert.strictEqual(r.rec[0].slot, 1, 'primeira casa livre testada (empate) — a menor');
    assert.deepStrictEqual(r.rec2, ['c'], 'com A+B em campo, C estende a cadeia e Z continua de fora');
  });

  await test('optimizeTeamOrder: acha a ordem de casas que rende mais encadeamentos e mantém as casas ocupadas', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, skillEff, trig, eff) => ({ id, name:id.toUpperCase(), tags:[], rarity:'R', skill:{name:'S'+id, effects:skillEff}, supreme:{name:'U'+id, effects:[]}, combo:{name:'C'+id, triggers:trig, effects:eff} });
      state.characters = [
        mk('a', ['derrubada'], [], []),
        mk('b2', [], ['derrubada'], []),            // pega a derrubada primeiro se estiver numa casa menor, mas não continua
        mk('b1', [], ['derrubada'], ['empurrao']),  // pega a derrubada e causa empurrão
        mk('c', [], ['empurrao'], []),
      ];
      state.team = ['b2', null, 'b1', 'c', null, 'a'];
      const antes = comboScoreFor(state.team);
      const res = optimizeTeamOrder();
      const depois = comboScoreFor(res.team);
      const ocupadas = res.team.map(x => x ? 1 : 0).join('');
      state.team = res.team;
      const again = optimizeTeamOrder();
      state.team = ['a'];
      const solo = optimizeTeamOrder();
      state.characters = bk[0]; state.team = bk[1];
      return { antes, depois, ocupadas, changed: res.changed, againChanged: again.changed, solo };
    })()`);
    assert.ok(r.depois > r.antes, 'a ordem otimizada rende mais (' + r.antes + ' → ' + r.depois + ')');
    assert.strictEqual(r.ocupadas, '101101', 'continua nas mesmas casas ocupadas');
    assert.strictEqual(r.changed, true);
    assert.strictEqual(r.againChanged, false, 'já otimizada: não propõe mudar de novo');
    assert.strictEqual(r.solo, null, 'com 1 guerreiro não há o que reordenar');
  });

  await test('"Gerar melhor ordem": tank vai pra frente (Casas 1 a 3) sem abrir mão de muitos combos; sem tank, ordem de sempre', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, type, skillEff, trig, eff) => ({ id, name:id.toUpperCase(), type, tags:[], rarity:'R', skill:{name:'S'+id, effects:skillEff}, supreme:{name:'U'+id, effects:[]}, combo:{name:'C'+id, triggers:trig, effects:eff} });
      // a puxa b e c: sem tank o melhor é a primeiro; t (Defesa) não participa de combos e deve ir pra frente
      state.characters = [ mk('a','Ataque',['derrubada'],[],[]), mk('b','Ataque',[],['derrubada'],['empurrao']), mk('c','Ataque',[],['empurrao'],[]), mk('t','Defesa',[],[],[]) ];
      state.team = ['a','b','c',null,null,'t'];
      const res = optimizeTeamOrder();
      const frente = res.team.slice(0, 3);
      const semTank = (() => { state.characters.forEach(c => { c.type = 'Ataque'; }); _roleCache.clear(); const x = optimizeTeamOrder(['a','b','c',null,null,'t']); return x.after.total === x.max; })();
      state.characters = bk[0]; state.team = bk[1]; _roleCache.clear();
      return { frente, tankNaFrente: frente.includes('t'), depois: res.after.total, max: res.max, tolerancia: res.after.total >= Math.floor(res.max * FRONT_COMBO_TOLERANCE), semTank };
    })()`);
    assert.ok(r.tankNaFrente, 'o tank foi pra uma das Casas 1 a 3: ' + r.frente);
    assert.ok(r.tolerancia, 'ficou dentro da tolerância de combos (' + r.depois + ' de ' + r.max + ')');
    assert.ok(r.semTank, 'sem tank, a ordem continua a que rende o máximo de encadeamentos');
  });

  await test('"Gerar melhor ordem" com guerreiros reais: tank de ofício (papel Tank, mesmo em 3º papel) vai pra frente; sem tank, quem tem sobrevivência/reviver vai pra frente', () => {
    const r = evalIn(sandbox, `(() => {
      const nm = n => state.characters.find(c => c.name === n).id, nome = i => getChar(i).name;
      const a = optimizeTeamOrder([nm('Goku SS4'), nm('Vegeta SSG'), nm('Gogeta SS4'), nm('Broly (DBS)'), nm('Kefla'), nm('Beerus')]);
      const b = optimizeTeamOrder([nm('Goku SSJ Deus'), nm('Android 18'), nm('Goku Black (Rose)'), nm('Janemba'), nm('Goku SSGSS'), nm('Goku SS4')]);
      return { a: a.team.slice(0, 3).map(nome), b: b.team.slice(0, 3).map(nome) };
    })()`);
    assert.ok(r.a.includes('Broly (DBS)'), 'Broly (DBS) tem o papel Tank e vai pra frente: ' + r.a);
    assert.ok(r.b.includes('Goku SS4'), 'sem tank, Goku SS4 (sobrevivência) vai pra frente: ' + r.b);
  });

  await test('late game e cash: nunca SR/R e quase só raros (Limitado/Lenda/Ultimate); grupo SS4 vale por "ss4", "ssj 4", "super saiyajin 4" e pelo nome', () => {
    const r = evalIn(sandbox, `(() => {
      const q = t => buildDescribedTeams(parseTeamPrompt(t), 3).list.map(o => o.team.filter(Boolean).map(getChar));
      const late = q('monte uma comp late game'), cash = q('monte uma comp cash'), lateQ = q('late game de queimadura');
      const nRaros = l => l.map(tm => tm.filter(c => rarityRank(c.rarity) <= 2).length);
      const tem = l => l.some(tm => tm.some(c => rarityRank(c.rarity) >= 4));
      const ss4 = t => parseTeamPrompt(t).tags.includes('SS4');
      const todosSS4 = buildDescribedTeams(parseTeamPrompt('time de ssj 4'), 3).hardN;
      const porNome = state.characters.filter(c => /\\bss4\\b/i.test(c.name)).every(c => descHardOk(c, { genders:[], races:[], tags:['SS4'], affs:[], rars:[] }));
      return { lateRaros: nRaros(late), cashRaros: nRaros(cash), lateQRaros: nRaros(lateQ), srLate: tem(late) || tem(cash) || tem(lateQ),
        ss4: ['time de ss4', 'time de ssj 4', 'time de ssj4', 'time de super saiyajin 4', 'time de saiyajin 4'].map(ss4), todosSS4, nSS4: state.characters.filter(c => (c.tags || []).includes('SS4')).length, porNome };
    })()`);
    assert.ok(!r.srLate, 'late/cash nunca trazem SR ou R');
    assert.ok(r.lateRaros.every(n => n >= 4) && r.cashRaros.every(n => n >= 4), 'late e cash: pelo menos 4 raros por time: ' + r.lateRaros + ' / ' + r.cashRaros);
    assert.ok(r.lateQRaros.every(n => n >= 3), 'late game com outro filtro ainda usa bastante raro: ' + r.lateQRaros);
    assert.ok(r.ss4.every(Boolean), 'todas as grafias de SS4 são reconhecidas');
    assert.strictEqual(r.todosSS4, r.nSS4, 'o filtro SS4 pega todos os guerreiros SS4 do site');
    assert.ok(r.porNome, 'o grupo SS4 também vale pelo nome do guerreiro');
  });

  await test('filtro com poucos guerreiros (ex.: só 5 SS4) nunca deixa a equipe incompleta: entram todos do filtro e o resto é completado, respeitando "sem X" e a fase', () => {
    const r = evalIn(sandbox, `(() => {
      const q = t => { const cr = parseTeamPrompt(t); const b = buildDescribedTeams(cr, 3); return { b, cr }; };
      const tam = o => o.list.map(x => x.team.filter(Boolean).length);
      const ss4 = q('time de ss4'), tag = new Set(state.characters.filter(c => (c.tags || []).includes('SS4')).map(c => c.id));
      const todosDentro = ss4.b.list.every(o => [...tag].every(id => o.team.includes(id)));
      const cash = q('comp cash de ss4'), semAtaque = q('time de ss4 sem tipo ataque');
      const raro = q('so feminino ss4');
      const chars = o => o.list.flatMap(x => x.team.filter(Boolean).map(getChar));
      return { ss4: tam(ss4.b), todosDentro, cash: tam(cash.b), cashSemSR: chars(cash.b).every(c => rarityRank(c.rarity) <= 3),
        sem: tam(semAtaque.b), semSemAtaque: chars(semAtaque.b).filter(c => !(c.tags || []).includes('SS4')).every(c => c.type !== 'Ataque'),
        nada: tam(raro.b), nadaHard: raro.b.hardN, filled: ss4.b.filled };
    })()`);
    assert.ok(r.ss4.length && r.ss4.every(n => n === 6), 'SS4: todas as equipes com 6 guerreiros: ' + r.ss4);
    assert.ok(r.todosDentro, 'os 5 SS4 entram em todas as opções');
    assert.ok(r.filled);
    assert.ok(r.cash.every(n => n === 6) && r.cashSemSR, 'cash + SS4: completa sem SR/R');
    assert.ok(r.sem.every(n => n === 6) && r.semSemAtaque, 'o que a pessoa não quer ("sem tipo ataque") continua valendo nas vagas completadas');
    assert.ok(r.nada.length && r.nada.every(n => n === 6), 'mesmo sem nenhum guerreiro no filtro, a equipe sai completa: ' + r.nada + ' (hardN ' + r.nadaHard + ')');
  });

  await test('IA/leitura local entende early/mid/late game e "comp free"/"comp cash"; free/early quase não usam raros, cash usa', () => {
    const r = evalIn(sandbox, `(() => {
      const f = t => parseTeamPrompt(t).fase;
      const raros = o => o.team.filter(Boolean).map(getChar).filter(c => rarityRank(c.rarity) <= 2);
      const crit = k => parseTeamPrompt('monte uma comp ' + k);
      const free = buildDescribedTeams(crit('free'), 3), early = buildDescribedTeams(crit('early game'), 3), mid = buildDescribedTeams(crit('mid game'), 3), cash = buildDescribedTeams(crit('cash'), 3);
      return {
        fases: [f('comp free'), f('time f2p'), f('sem gastar nada'), f('comp casher'), f('comp cash'), f('time de early game'), f('mid game'), f('late game'), f('endgame'), f('time de queimadura')],
        vazioFree: parseTeamPrompt('comp free').vazio,
        freeRaros: free.list.map(o => raros(o).length), freeUlt: free.list.some(o => raros(o).some(c => rarityRank(c.rarity) < 2)),
        earlyRaros: early.list.map(o => raros(o).length), midRaros: mid.list.map(o => raros(o).length), midUlt: mid.list.map(o => o.team.filter(Boolean).map(getChar).filter(c => rarityRank(c.rarity) === 0).length),
        cashRaros: cash.list.map(o => raros(o).length), n: free.list.length,
      };
    })()`);
    assert.deepStrictEqual(r.fases, ['free', 'free', 'free', 'cash', 'cash', 'early', 'mid', 'late', 'late', '']);
    assert.strictEqual(r.vazioFree, false, 'pedir só "comp free" já é um pedido válido');
    assert.ok(r.n >= 1);
    assert.ok(r.freeRaros.every(n => n <= 1) && !r.freeUlt, 'free: no máx. 1 Limitado e nenhum Lendário/Ultimate: ' + r.freeRaros);
    assert.ok(r.earlyRaros.every(n => n <= 2), 'early: no máx. 2 raros (só Limitado, nunca Lendário/Ultimate): ' + r.earlyRaros);
    assert.ok(r.midRaros.every(n => n <= 3) && r.midUlt.every(n => n <= 1), 'mid: até 3 raros e 1 Ultimate: ' + r.midRaros);
    assert.ok(Math.max(...r.cashRaros) >= 3, 'cash usa bastante raro: ' + r.cashRaros);
  });

  await test('comboSummary conta os encadeamentos, os inícios com combo e a maior cadeia da equipe', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, skillEff, trig, eff) => ({ id, name:id.toUpperCase(), tags:[], rarity:'R', skill:{name:'S'+id, effects:skillEff}, supreme:{name:'U'+id, effects:[]}, combo:{name:'C'+id, triggers:trig, effects:eff} });
      state.characters = [ mk('a',['derrubada'],[],[]), mk('b',[],['derrubada'],['empurrao']), mk('c',[],['empurrao'],[]) ];
      state.team = ['a','b','c',null,null,null];
      const s = comboSummary(state.team);
      const vazio = comboSummary(['a',null,null,null,null,null]);
      state.characters = bk[0]; state.team = bk[1];
      return { s, vazio };
    })()`);
    assert.strictEqual(r.s.starts, 1, 'só a Habilidade de A inicia combo');
    assert.strictEqual(r.s.total, 2, 'A→B→C: B e C são puxados');
    assert.strictEqual(r.s.best.n, 2);
    assert.strictEqual(r.vazio.total, 0);
  });

  await test('comboMaxFor: habilidades sem efeito de combo não entram no máximo, e cada cadeia puxa no máx. 1 por guerreiro em campo', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, skillEff, supEff) => ({ id, name:id, tags:[], rarity:'R', skill:{name:'S', effects:skillEff}, supreme:{name:'U', effects:supEff}, combo:{name:'C', triggers:[], effects:[]} });
      state.characters = [ mk('a',['derrubada'],['empurrao']), mk('b',['derrubada'],[]), mk('c',[],[]) ];
      const cheio = comboMaxFor(['a','b','c',null,null,null]);
      const um = comboMaxFor(['a',null,null,null,null,null]);
      state.characters = bk[0]; state.team = bk[1];
      return { cheio, um };
    })()`);
    assert.strictEqual(r.cheio.starters, 3, 'A (2) + B (1); C não inicia combo');
    assert.strictEqual(r.cheio.max, 9, '3 inícios × 3 guerreiros');
    assert.strictEqual(r.cheio.abilities, 6);
    assert.strictEqual(r.um.max, 2);
  });

  await test('analyzeRoles: reconhece cura, tank, controle, suporte e dano pelo texto das habilidades', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = state.characters;
      const mk = (id, type, skill, supreme) => ({ id, name:'Teste ' + id, type, tags:[], rarity:'R', skill:{name:'S', desc:skill, effects:[]}, supreme:{name:'U', desc:supreme, effects:[]}, combo:{name:'C', triggers:[], effects:[]} });
      const out = {
        cura: analyzeRoles(mk('h', 'Habilidade', 'Cura todos os aliados em 90% do ATQ.', 'Restaura PV para 2 aliados com menor PV.')).roles,
        tank: analyzeRoles(mk('t', 'Defesa', 'Ganha Escudo de 30% do PV Máx. e aumenta a Redução de Dano em 20%.', 'Protege aliados da mesma coluna e absorve 35% do dano.')).roles,
        ctrl: analyzeRoles(mk('c', 'Habilidade', 'Ataca todos os inimigos, 70% de chance de causar [Atordoamento] e [Silêncio].', 'Reduz 300 de Fúria do alvo e causa [Paralisia].')).roles,
        sup: analyzeRoles(mk('s', 'Habilidade', 'Aumenta o ATQ e a DEF de todos os aliados em 20%.', 'Recupera 200 de Fúria para todos os aliados e concede escudo aos aliados.')).roles,
        dano: analyzeRoles(mk('d', 'Ataque', 'Ataca um único inimigo causando 30% de dano adicional.', 'Ataca todos os inimigos, aumenta a Taxa de Crítico em 30% e causa dano extra.')).roles,
        cond: analyzeRoles(mk('x', 'Ataque', 'Quando um guerreiro aliado é derrotado, recupera 8% da vida.', '')).roles,
      };
      state.characters = bk;
      return out;
    })()`);
    assert.strictEqual(r.cura[0], 'cura');
    assert.ok(r.tank.includes('tank'));
    assert.ok(r.ctrl.includes('controle'));
    assert.ok(r.sup.includes('suporte'));
    assert.strictEqual(r.dano[0], 'dano');
    assert.ok(!r.cond.includes('cura'), 'curar a si quando um aliado morre não faz do guerreiro um curandeiro');
  });

  await test('Sobrevivência: quem revive ou tem 2+ habilidades de autocura (cura própria/roubo de vida) entra; 1 só não; curar aliados é Cura', () => {
    const r = evalIn(sandbox, `(() => {
      const mk = (id, type, skill, sup) => ({ id, name:'Sv ' + id, type, tags:[], rarity:'R', skill:{name:'S', desc:skill, effects:[]}, supreme:{name:'U', desc:sup, effects:[]}, combo:{name:'C', triggers:[], effects:[]} });
      const roles = (...a) => analyzeRoles(mk(...a)).roles;
      return {
        uma: roles('1', 'Ataque', 'Ataca um único inimigo.', 'Ataca todos os inimigos e recupera 20% da vida.'),
        duas: roles('2', 'Ataque', 'Ataca um único inimigo e recupera 10% do PV.', 'Ataca todos os inimigos, com +40% de Roubo de Vida.'),
        reviver: roles('3', 'Ataque', 'Ataca um único inimigo.', 'Se for derrotado, revive com 30% do PV.'),
        reviverAliado: roles('4', 'Habilidade', 'Revive um aliado derrotado com 30% do PV.', ''),
        healer: roles('5', 'Habilidade', 'Cura todos os aliados em 90% do ATQ.', ''),
        duasPil: analyzeRoles(mk('6', 'Ataque', 'Recupera 10% da vida.', 'Aumenta o Roubo de Vida em 30%.')).pillars,
      };
    })()`);
    assert.ok(!r.uma.includes('sobrevivencia'), 'só 1 habilidade de autocura não basta (' + r.uma + ')');
    assert.ok(r.duas.includes('sobrevivencia'), '2 habilidades de autocura (cura própria + roubo de vida) entram (' + r.duas + ')');
    assert.ok(r.reviver.includes('sobrevivencia'), 'reviver entra (' + r.reviver + ')');
    assert.ok(!r.reviverAliado.includes('sobrevivencia'), 'reviver um aliado não é Sobrevivência (' + r.reviverAliado + ')');
    assert.ok(r.healer.includes('cura') && !r.healer.includes('sobrevivencia') && !r.healer.includes('suporte'), 'curar aliados continua sendo Cura');
    assert.ok(!r.duas.includes('suporte') && !r.duas.includes('cura'), 'autocura nunca vira Suporte nem Cura');
    assert.strictEqual(r.duasPil.suporte, 0);
  });

  await test('papéis: atordoamento com chance baixa não é Controle; guardar/assumir o dano dos aliados é Suporte; tipo Ataque exige muito mais defesa pra ser Tank', () => {
    const r = evalIn(sandbox, `(() => {
      const mk = (id, type, skill, sup, pas) => ({ id, name: 'Rl ' + id, type, tags: [], rarity: 'R', skill: { name: 'S', desc: skill, effects: [] }, supreme: { name: 'U', desc: sup, effects: [] }, combo: { name: 'C', triggers: [], effects: [] } });
      const roles = (...a) => analyzeRoles(mk(...a)).roles;
      const ctrlScore = (...a) => analyzeRoles(mk(...a)).score.controle;
      return {
        stunBaixoScore: ctrlScore('1', 'Habilidade', 'Ataca um único inimigo, com 30% de chance de causar [Atordoamento] (incapacidade de agir por 1 turno).', 'Ataca um único inimigo com 25% de chance de causar [Silêncio].'),
        stunAltoScore: ctrlScore('2', 'Habilidade', 'Ataca um único inimigo, com 70% de chance de causar [Atordoamento] (incapacidade de agir por 1 turno).', 'Ataca todos os inimigos com 60% de chance de causar [Paralisia] e [Silêncio].'),
        stunBaixo: roles('1', 'Habilidade', 'Ataca um único inimigo, com 30% de chance de causar [Atordoamento] (incapacidade de agir por 1 turno).', 'Ataca todos os inimigos com 25% de chance de causar [Silêncio].'),
        stunAlto: roles('2', 'Habilidade', 'Ataca um único inimigo, com 70% de chance de causar [Atordoamento] (incapacidade de agir por 1 turno).', 'Ataca todos os inimigos com 60% de chance de causar [Paralisia] e [Silêncio].'),
        areaBaixo: ctrlScore('6', 'Habilidade', 'Ataca um único inimigo.', 'Ataca todos os inimigos. Tem 30% de chance de reduzir 300 de raiva de cada inimigo e 20% de chance de causar [Imobilização].'),
        unicoBaixo: ctrlScore('7', 'Habilidade', 'Ataca um único inimigo.', 'Ataca um único inimigo. Tem 30% de chance de reduzir 300 de raiva do alvo e 20% de chance de causar [Imobilização].'),
        absorveAdicional: analyzeRoles(mk('8', 'Ataque', 'Ataca um único inimigo, absorve 20% da taxa de bloqueio do alvo, causa 35% de dano adicional e absorve 200 pontos de raiva do alvo.', '')).score.tank,
        guardiao: roles('3', 'Habilidade', 'Ataca um único inimigo.', 'No início de cada turno, concede [Guardião] ao aliado da linha de frente com maior ataque. A unidade com esse estado, ao sofrer um ataque, fará com que o guerreiro assuma 70% do dano.'),
        ataqueDef: roles('4', 'Ataque', 'Causa 30% de dano adicional.', 'Aumenta a própria Taxa de Redução de Dano em 20%. Aumenta a própria DEF em 30%.'),
        defesaDef: roles('5', 'Defesa', 'Ataca um único inimigo.', 'Aumenta a própria Taxa de Redução de Dano em 20%. Aumenta a própria DEF em 30%.'),
      };
    })()`);
    assert.ok(r.stunBaixoScore < 4, 'atordoar/silenciar com chance baixa pesa pouco (' + r.stunBaixoScore + ')');
    assert.ok(r.stunAltoScore >= 4 && r.stunAltoScore - r.stunBaixoScore >= 1.5, 'com chance alta pesa bem mais e vira Controle (' + r.stunAltoScore + ')');
    assert.ok(r.stunAlto.includes('controle'), 'efeitos de controle com chance alta continuam sendo Controle (' + r.stunAlto + ')');
    assert.ok(r.absorveAdicional < 3, '"absorve ... dano adicional" (atributo do alvo) não conta como Tank (' + r.absorveAdicional + ')');
    assert.ok(r.areaBaixo > r.unicoBaixo, 'em golpe de área a chance baixa não diminui o peso do controle (' + r.areaBaixo + ' x ' + r.unicoBaixo + ')');
    assert.ok(r.guardiao.includes('suporte'), 'assumir o dano dos aliados é Suporte (' + r.guardiao + ')');
    assert.ok(r.defesaDef.includes('tank'), 'tipo Defesa com redução de dano e DEF é Tank');
    assert.ok(!r.ataqueDef.includes('tank') && r.ataqueDef[0] === 'dano', 'tipo Ataque com o mesmo texto fica Dano (' + r.ataqueDef + ')');
  });

  await test('Dano Contínuo (sangramento etc.) entra mesmo quando o dano do guerreiro é bem maior (Janemba); e o bloco "Papel em batalha" não tem mais o texto explicativo', () => {
    const r = evalIn(sandbox, `(() => {
      const c = state.characters.find(x => x.name === 'Janemba');
      return { roles: analyzeRoles(c).roles, card: renderRoleCard(c) };
    })()`);
    assert.ok(r.roles.includes('dano') && r.roles.includes('dot'), 'Janemba: Dano + Dano Contínuo (' + r.roles + ')');
    assert.ok(!r.card.includes('Lido automaticamente'), 'o texto explicativo saiu do bloco');
  });

  await test('balanceScore premia equipe com dano, tank, suporte e controle; missingPillars aponta o que falta', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, type, skill) => ({ id, name:'Eq ' + id, type, tags:[], rarity:'R', skill:{name:'S', desc:skill, effects:[]}, supreme:{name:'U', desc:'', effects:[]}, combo:{name:'C', triggers:[], effects:[]} });
      state.characters = [
        mk('d1','Ataque','Causa 30% de dano adicional.'), mk('d2','Ataque','Causa dano extra a todos os inimigos.'),
        mk('t1','Defesa','Ganha Escudo e aumenta a Redução de Dano em 20%.'), mk('t2','Defesa','Aumenta a DEF própria em 20%.'),
        mk('s1','Habilidade','Cura todos os aliados em 90% do ATQ e aumenta o ATQ de todos os aliados.'),
        mk('c1','Habilidade','Causa [Atordoamento] e [Silêncio] nos inimigos e reduz a Fúria do alvo.'),
      ];
      const ids = state.characters.map(c => c.id);
      const solo = ['d1','d2','d1','d2'].slice(0,2);
      const equilibrada = balanceScore(ids);
      const soDano = balanceScore(['d1','d2']);
      const miss = missingPillars(['d1','d2']);
      state.characters = bk[0]; state.team = bk[1];
      return { equilibrada, soDano, miss };
    })()`);
    assert.ok(r.equilibrada > 0.9, 'equipe completa e variada fica perto de 100% (' + r.equilibrada + ')');
    assert.ok(r.soDano < r.equilibrada, 'só dano é menos equilibrado');
    assert.ok(r.miss.includes('tank') && r.miss.includes('suporte'), 'só dano: faltam tank e suporte');
  });

  await test('buildTeamOptions completa a equipe mantendo os guerreiros escolhidos, sem repetir e respeitando a raridade', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, rar, type, skill, trig, eff, skEff) => ({ id, name:'Bt ' + id, type, tags:[], rarity:rar, skill:{name:'S', desc:skill, effects:skEff||[]}, supreme:{name:'U', desc:'', effects:[]}, combo:{name:'C', triggers:trig||[], effects:eff||[]} });
      state.characters = [
        mk('a','SSR','Ataque','Causa dano adicional.',[],[],['derrubada']),
        mk('b','SSR','Defesa','Ganha Escudo e Redução de Dano.',['derrubada'],['empurrao']),
        mk('c','SR','Habilidade','Cura todos os aliados em 90% do ATQ.',['empurrao'],[]),
        mk('d','SSR','Habilidade','Causa [Atordoamento] e [Silêncio] nos inimigos.',['derrubada'],[]),
        mk('e','R','Ataque','Causa dano extra.',[],[]),
        mk('f','SSR [Limitado]','Ataque','Causa dano adicional a todos os inimigos.',[],[]),
        mk('g','SSR','Defesa','Aumenta a DEF própria.',[],[]),
      ];
      state.team = ['a', null, null, null, null, null];
      const todas = buildTeamOptions('equilibrado', 'all', 3);
      const ssr = buildTeamOptions('equilibrado', 'SSR', 3);
      state.team = ['a','b','c','d','e','f'];
      const cheia = buildTeamOptions('equilibrado', 'all', 3);
      state.team = [];
      const vazia = buildTeamOptions('equilibrado', 'all', 3);
      state.characters = bk[0]; state.team = bk[1];
      return {
        nTodas: todas.length, todasOk: todas.every(o => o.team.filter(Boolean).length === 6 && new Set(o.team.filter(Boolean)).size === 6 && o.team.includes('a')),
        ssrOnly: ssr.every(o => o.team.filter(Boolean).every(id => id === 'a' || ['b','d','f','g'].includes(id))),
        nSsr: ssr.length, cheia: cheia.length, vazia: vazia.length,
        ordenado: todas.every((o, i) => i === 0 || todas[i-1].score >= o.score),
      };
    })()`);
    assert.ok(r.nTodas >= 1);
    assert.ok(r.todasOk, 'sempre 6 guerreiros distintos, com o escolhido dentro');
    assert.ok(r.ssrOnly && r.nSsr >= 0, 'com "Só SSR" só entram SSR (inclui Limitado) além do guerreiro escolhido');
    assert.strictEqual(r.cheia, 0, 'equipe cheia não tem o que completar');
    assert.strictEqual(r.vazia, 0, 'sem nenhum guerreiro escolhido não monta nada');
    assert.ok(r.ordenado);
  });

  await test('recommendForTeam filtra por raridade (SSR inclui Limitado, exclui SR/R)', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, rar, trig) => ({ id, name:id.toUpperCase(), tags:[], rarity:rar, skill:{name:'S'+id, effects:id==='a'?['derrubada']:[]}, supreme:{name:'U'+id, effects:[]}, combo:{name:'C'+id, triggers:trig, effects:[]} });
      state.characters = [ mk('a','SSR',[]), mk('s1','SSR',['derrubada']), mk('s2','SSR [Limitado]',['derrubada']), mk('r1','SR',['derrubada']), mk('r2','R',['derrubada']) ];
      state.team = ['a', null, null, null, null, null];
      const ids = x => recommendForTeam(10, x).map(y => y.char.id).sort().join(',');
      const out = { all: ids('all'), ssr: ids('SSR'), sr: ids('SR'), r: ids('R'), none: ids() };
      state.characters = bk[0]; state.team = bk[1];
      return out;
    })()`);
    assert.strictEqual(r.ssr, 's1,s2');
    assert.strictEqual(r.sr, 'r1');
    assert.strictEqual(r.r, 'r2');
    assert.strictEqual(r.all, 'r1,r2,s1,s2');
    assert.strictEqual(r.none, 'r1,r2,s1,s2');
  });

  await test('recommendForTeam com equipe cheia sugere trocas e equipe vazia não sugere nada', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, skillEff, trig, eff) => ({ id, name:id.toUpperCase(), tags:[], rarity:'R', skill:{name:'S'+id, effects:skillEff}, supreme:{name:'U'+id, effects:[]}, combo:{name:'C'+id, triggers:trig, effects:eff} });
      state.characters = [
        mk('a', ['derrubada'], [], []), mk('f1', [], [], []), mk('f2', [], [], []), mk('f3', [], [], []), mk('f4', [], [], []), mk('f5', [], [], []),
        mk('b', [], ['derrubada'], []),
      ];
      state.team = [];
      const vazio = recommendForTeam(5).length;
      state.team = ['a','f1','f2','f3','f4','f5'];
      const rec = recommendForTeam(5).map(x => ({ id:x.char.id, replaced:x.replacedId }));
      state.characters = bk[0]; state.team = bk[1];
      return { vazio, rec };
    })()`);
    assert.strictEqual(r.vazio, 0);
    assert.strictEqual(r.rec.length, 1);
    assert.strictEqual(r.rec[0].id, 'b');
    assert.notStrictEqual(r.rec[0].replaced, 'a', 'não troca o guerreiro que inicia a cadeia');
  });

  await test('quem inicia a cadeia também persegue (uma vez): o Ataque Combinado dele entra na própria cadeia', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.characters, state.team];
      const mk = (id, skillEff, trig, eff) => ({ id, name:id.toUpperCase(), tags:[], skill:{name:'S'+id, effects:skillEff}, supreme:{name:'U'+id, effects:[]}, combo:{name:'C'+id, triggers:trig, effects:eff} });
      state.characters = [
        mk('a', ['derrubada'], ['derrubada'], ['empurrao']),  // A causa derrubada e também persegue derrubada
        mk('b', [], ['empurrao'], ['derrubada']),              // B persegue empurrão e causa derrubada (devolveria pra A)
      ];
      state.team = ['a','b',null,null,null,null];
      const chain = simulateCombo('a','skill').map(s => s.charId + ':' + s.abilityKey);
      const cont = comboContinuations('a','skill').map(x => x.char.id);
      state.characters = bk[0]; state.team = bk[1];
      return { chain, cont };
    })()`);
    assert.deepStrictEqual(r.chain, ['a:skill','a:combo','b:combo'], 'A inicia, persegue a própria Derrubada uma vez e B continua; A não repete o combo');
    assert.deepStrictEqual(r.cont, ['a'], 'a lista de um passo também inclui o próprio A');
  });

  await test('renderSimPanel(): time vazio avisa; com time, mostra os 6 cards e as duas seções (Habilidade/Suprema) de quem está selecionado', () => {
    const r = evalIn(sandbox, `(() => {
      const backupChars = state.characters, backupTeam = state.team, backupSel = state.simCharId;
      const semTime = renderSimPanel();
      state.characters = [
        { id:'a', name:'A', tags:[], skill:{name:'Golpe A', effects:['derrubada']}, supreme:{name:'Supremo A', effects:[]}, combo:{name:'Comb A', triggers:[], effects:[]} },
        { id:'b', name:'B', tags:[], skill:{name:'Golpe B', effects:[]}, supreme:{name:'Supremo B', effects:[]}, combo:{name:'Comb B', triggers:['derrubada'], effects:[]} },
      ];
      state.team = ['a','b',null,null,null,null];
      state.simCharId = 'a';
      const comTime = renderSimPanel();
      state.characters = backupChars; state.team = backupTeam; state.simCharId = backupSel;
      return { semTime, comTime };
    })()`);
    assert.ok(!r.semTime.includes('kz-sim-roster'), 'sem ninguém no time não deveria mostrar a roleta de personagens');
    assert.ok(r.comTime.includes('data-sim-char="a"') && r.comTime.includes('data-sim-char="b"'), 'deveria listar os 2 do time como cards clicáveis');
    assert.ok(r.comTime.includes('Golpe A') && r.comTime.includes('Comb B'), 'seção de Habilidade de A deveria mostrar A e o Ataque Comb. de B que ela ativa');
    assert.ok(r.comTime.includes('não causa efeito de combo'), 'seção de Suprema de A (sem efeitos) deveria avisar que não continua em nada');
  });

  await test('simulateCombo() segue a prioridade de casa (menor número primeiro) e encadeia até onde der', () => {
    const r = evalIn(sandbox, `(() => {
      const backupChars = state.characters, backupTeam = state.team;
      state.characters = [
        { id:'a', name:'A', tags:[], skill:{name:'Golpe A', effects:['derrubada']}, supreme:{name:'Supremo A', effects:[]}, combo:{name:'Comb A', triggers:[], effects:[]} },
        { id:'b', name:'B', tags:[], skill:{name:'Golpe B', effects:[]}, supreme:{name:'Supremo B', effects:[]}, combo:{name:'Comb B', triggers:['derrubada'], effects:[]} },
        { id:'c', name:'C', tags:[], skill:{name:'Golpe C', effects:[]}, supreme:{name:'Supremo C', effects:[]}, combo:{name:'Comb C', triggers:['derrubada'], effects:['empurrao']} },
        { id:'d', name:'D', tags:[], skill:{name:'Golpe D', effects:[]}, supreme:{name:'Supremo D', effects:[]}, combo:{name:'Comb D', triggers:['empurrao'], effects:[]} },
      ];
      // casas: 1=a, 2=c, 3=d, 4=b — tanto b (casa4) quanto c (casa2) reagem a "derrubada",
      // mas c deveria ganhar por estar numa casa de número menor.
      state.team = ['a','c','d','b',null,null];
      const chain = simulateCombo('a','skill').map(step => step.charId);
      const html = renderAtkSection('a','skill');
      state.characters = backupChars; state.team = backupTeam;
      return { chain, html };
    })()`);
    assert.deepStrictEqual(r.chain, ['a','c','d'], 'c (casa 2) deveria entrar antes de b (casa 4), e d deveria continuar a cadeia depois de c');
    assert.ok(r.html.includes('3 hits'), 'deveria anunciar a cadeia completa de 3 hits');
    const tagCount = (r.html.match(/kz-atk-priority-tag/g) || []).length;
    assert.strictEqual(tagCount, 1, 'só um card deveria ganhar o selo de prioridade');
    const cCardIdx = r.html.indexOf('Comb C');
    const bCardIdx = r.html.indexOf('Comb B');
    const tagIdx = r.html.indexOf('kz-atk-priority-tag');
    assert.ok(tagIdx > -1 && cCardIdx > -1 && bCardIdx > -1 && tagIdx < cCardIdx && Math.abs(tagIdx - cCardIdx) < Math.abs(tagIdx - bCardIdx),
      'o selo de prioridade deveria estar no card de C (casa menor), não no de B');
  });

  console.log('\n[Descreva o time]');

  await test('parseTeamPrompt entende efeito, gênero, raça, afinidade e papel (sem acento, em português)', () => {
    const r = evalIn(sandbox, `(() => {
      const f = t => { const c = parseTeamPrompt(t); return { mechs:c.mechs.map(m=>m.key), genders:c.genders, races:c.races, affs:c.affs, roles:c.roles, vazio:c.vazio, mode:c.mode }; };
      return { burn:f('quero um time de burn'), fem:f('quero um time feminino'), mix:f('time de saiyajins de Fogo com atordoamento e controle'), nada:f('oi tudo bem'), combos:f('time de combos de sangramento') };
    })()`);
    assert.deepStrictEqual(r.burn.mechs, ['queimadura']);
    assert.deepStrictEqual(r.fem.genders, ['Feminino']);
    assert.deepStrictEqual(r.mix.races, ['Saiyajin']);
    assert.deepStrictEqual(r.mix.affs, ['Fogo']);
    assert.ok(r.mix.mechs.includes('atordoamento') && r.mix.roles.includes('controle'));
    assert.strictEqual(r.nada.vazio, true, 'texto sem pedido reconhecível não monta time');
    assert.strictEqual(r.combos.mode, 'combos');
    assert.deepStrictEqual(r.combos.mechs, ['sangramento']);
  });

  await test('"time de queimadura" só escolhe quem causa Queimadura; "time feminino" só escolhe mulheres', () => {
    const r = evalIn(sandbox, `(() => {
      const burn = buildDescribedTeams(parseTeamPrompt('quero um time de queimadura'), 3);
      const fem = buildDescribedTeams(parseTeamPrompt('quero um time feminino'), 3);
      const ids = o => o.team.filter(Boolean);
      return {
        burnN: burn.list.length, burnTam: ids(burn.list[0]).length,
        burnTodos: ids(burn.list[0]).every(id => descRelevance(getChar(id), parseTeamPrompt('queimadura')).rel > 0),
        femTodas: fem.list.every(o => ids(o).every(id => getChar(id).gender === 'Feminino')),
        femTam: ids(fem.list[0]).length,
      };
    })()`);
    assert.ok(r.burnN >= 1 && r.burnTam === 6);
    assert.ok(r.burnTodos, 'todos os 6 deveriam ter Queimadura nas habilidades');
    assert.ok(r.femTodas && r.femTam === 6);
  });

  await test('filtro que ninguém atende não quebra e avisa (e ainda monta equipes completas); painel renderiza e Usar aplica o time', () => {
    const r = evalIn(sandbox, `(() => {
      const nenhum = buildDescribedTeams(parseTeamPrompt('time feminino de androides lendario'), 3);
      const nenhumTam = nenhum.list.map(o => o.team.filter(Boolean).length);
      const crit = parseTeamPrompt('time de queimadura');
      state.descRes = { texto:'time de queimadura', crit, ...buildDescribedTeams(crit, 3) };
      const html = renderDescribePanel();
      applyDescOption(0);
      const depois = state.team.filter(Boolean).length;
      state.team = [null,null,null,null,null,null]; state.descRes = null; state.descText = '';
      return { nenhum: nenhum.hardN, nenhumTam, painel: html.includes('data-desc-apply') && html.includes('Entendi'), depois };
    })()`);
    assert.strictEqual(r.nenhum, 0, 'ninguém atende o filtro');
    assert.ok(r.nenhumTam.length && r.nenhumTam.every(n => n === 6), 'mesmo assim as equipes saem completas: ' + r.nenhumTam);
    assert.ok(r.painel);
    assert.strictEqual(r.depois, 6);
  });

  await test('Descreva o time: frases livres, "sem X", nomes citados e pedido geral', () => {
    const r = evalIn(sandbox, `(() => {
      const f = t => { const c = parseTeamPrompt(t); return { mechs:c.mechs.map(m=>m.key), roles:c.roles, excl:c.excl && c.excl.tags, races:c.races, refs:c.refs, geral:c.geral, vazio:c.vazio }; };
      const sem = buildDescribedTeams(parseTeamPrompt('time de saiyajins sem ssg'), 1).list[0];
      const goku = buildDescribedTeams(parseTeamPrompt('time do goku'), 1).list[0];
      const nomes = goku.team.filter(Boolean).map(id => getChar(id).name.split(' ')[0]);
      return {
        ar: f('time pra jogar o inimigo no ar'), travar: f('quero travar o supremo do inimigo'), sem: f('time de saiyajins sem ssg'),
        goku: f('time do goku'), geral: f('me monta o melhor time possivel'), lixo: f('blablabla'),
        semSSG: sem.team.filter(Boolean).every(id => !(getChar(id).tags || []).includes('SSG')),
        gokusNoTime: nomes.filter(n => n === 'Goku').length, tam: goku.team.filter(Boolean).length,
        semIA: typeof descIAdisponivel === 'undefined' && typeof pedirIADescricao === 'undefined',
      };
    })()`);
    assert.deepStrictEqual(r.ar.mechs, ['elevacao']);
    assert.ok(r.travar.mechs.includes('silencio'));
    assert.deepStrictEqual(r.sem.excl, ['SSG']);
    assert.deepStrictEqual(r.sem.races, ['Saiyajin']);
    assert.ok(r.semSSG, 'quem está depois de "sem" não pode entrar no time');
    assert.ok(r.goku.refs.includes('goku'));
    assert.ok(r.geral.geral && !r.geral.vazio);
    assert.strictEqual(r.lixo.vazio, true);
    assert.ok(r.gokusNoTime >= 1 && r.gokusNoTime <= 3 && r.tam === 6, 'time do Goku: até 3 versões dele, o resto completa');
    assert.ok(r.semIA, 'sem IA: o Descreva o time usa só a leitura por palavras-chave e os times da Comunidade');
  });

  await test('Descreva o time: nome completo do guerreiro não vira filtro de grupo ("Gogeta SS4" não é "só SS4") e o time sai completo', () => {
    const r = evalIn(sandbox, `(() => {
      const gog = state.characters.find(c => c.name === 'Gogeta SS4'), goku4 = state.characters.find(c => c.name === 'Goku SS4');
      const c1 = parseTeamPrompt('time com Gogeta SS4 como principal');
      const c2 = parseTeamPrompt('quero Goku SS4 e Vegeta SS4');
      const t = buildDescribedTeams(c1, 3).list;
      // citado pelo nome entra mesmo que não combine com os outros filtros do pedido (ex.: pediu tank e ele não é tank)
      const c3 = parseTeamPrompt('time de tank com Gogeta SS4');
      const t3 = buildDescribedTeams(c3, 3).list;
      return { forcadoComFiltro: t3.length > 0 && t3.every(o => o.team.includes(gog.id)), tankPedido: c3.roles.includes('tank'),
 nomes1: c1.names, tags1: c1.tags, refs1: c1.refs, nomes2: c2.names.map(id => getChar(id).name), tags2: c2.tags, gog: gog.id,
        tamanhos: t.map(o => o.team.filter(Boolean).length), todosTem: t.every(o => o.team.includes(gog.id)), n: t.length, naoSo4: t.some(o => o.team.some(id => id && !(getChar(id).tags || []).includes('SS4'))) };
    })()`);
    assert.ok(r.tankPedido && r.forcadoComFiltro, 'guerreiro citado entra em todas as opções mesmo com outro filtro no pedido');
    assert.deepStrictEqual(r.nomes1, [r.gog], 'o guerreiro citado entra obrigatório');
    assert.deepStrictEqual(r.tags1, [], 'o "SS4" do nome não vira filtro do grupo SS4');
    assert.deepStrictEqual(r.refs1, [], 'nome completo não puxa as outras versões do mesmo primeiro nome');
    assert.ok(r.nomes2.includes('Goku SS4') && r.nomes2.includes('Vegeta SS4') && !r.nomes2.includes('Goku'), '"Goku SS4" não puxa o Goku comum');
    assert.deepStrictEqual(r.tags2, []);
    assert.ok(r.n >= 2 && r.tamanhos.every(n => n === 6), 'saem várias opções, todas com 6 guerreiros');
    assert.ok(r.todosTem, 'todas as opções têm o guerreiro principal');
    assert.ok(r.naoSo4, 'o resto do time sai de todo o elenco, não só de quem é SS4');
  });

  await test('Descreva o time usa times da Comunidade: descrição que fala do assunto, filtros respeitados', () => {
    const r = evalIn(sandbox, `(() => {
      const burners = state.characters.filter(c => descRelevance(c, parseTeamPrompt('queimadura')).rel > 0).slice(0, 6).map(c => c.id);
      const homens = state.characters.filter(c => c.gender === 'Masculino').slice(0, 6).map(c => c.id);
      const post = (id, title, desc, ids, likes) => ({ id, userId:'u'+id, kind:'team', data:{ team:[...ids, null, null, null, null, null, null].slice(0, 6), levels:{} }, title, desc, author:'Fulano', createdAt:'2026-10-17', likes, reports:0 });
      const bak = state.communityPosts;
      state.communityPosts = [
        post('p1', 'Time do fogo', 'Time de burn: empilha queimadura e deixa o chefe derretendo', burners, 8),
        post('p2', 'Time de homens', 'Só porrada no meio', homens, 3),
        post('p3', 'Denunciado', 'queimadura queimadura', burners, 50),
      ];
      state.communityPosts[2].reports = 5;
      const burn = descPostsParecidos(parseTeamPrompt('quero um time de burn'), 'quero um time de burn');
      const fem = descPostsParecidos(parseTeamPrompt('quero um time feminino'), 'quero um time feminino');
      const html = renderDescComunidade(burn);
      state.communityPosts = bak;
      return { ids: burn.map(b => b.post.id), falaDe: burn[0] && burn[0].falaDe, fem: fem.length, html: html.includes('Da Comunidade') && html.includes('data-desc-com="p1"') };
    })()`);
    assert.deepStrictEqual(r.ids, ['p1'], 'só o post cuja descrição/guerreiros combinam, sem o denunciado nem o de homens');
    assert.ok(r.falaDe.includes('Queimadura'));
    assert.strictEqual(r.fem, 0, 'time feminino não sugere time de homens');
    assert.ok(r.html);
  });

  await test('fotos de perfil: só vale id da lista, arquivos existem e o seletor marca a escolhida', () => {
    const fs = require('fs'), path = require('path');
    const r = evalIn(sandbox, `(() => {
      const lista = AVATARES_FOTO.map(a => ({ id:a.id, src:a.src }));
      const ok = avatarFoto('foto:broly-dbs') && !avatarFoto('foto:inexistente') && !avatarFoto('<img onerror=1>') && !avatarFoto('');
      const html = avatarPickerHtml({ avatarCharId:'foto:broly-dbs' }, '<span>D</span>');
      const usa = avatarFotoOr({ avatarCharId:'foto:gohan-ssj2' }, 'FALLBACK').includes('gohan-ssj2.webp');
      const cai = avatarFotoOr({ avatarCharId:'foto:xx' }, 'FALLBACK') === 'FALLBACK' && avatarFotoOr(null, 'FALLBACK') === 'FALLBACK';
      return { lista, ok, marcada: /value="foto:broly-dbs" checked/.test(html), opcoes: (html.match(/name="perfilAvatarFoto"/g) || []).length, usa, cai };
    })()`);
    assert.ok(r.lista.length >= 3);
    r.lista.forEach(a => assert.ok(fs.existsSync(path.join(__dirname, a.src)), a.src + ' deveria existir'));
    assert.ok(r.ok && r.usa && r.cai);
    assert.ok(r.marcada);
    assert.strictEqual(r.opcoes, r.lista.length + 1, 'Discord + uma opção por foto');
  });

  await test("patente manual: o dono define a de qualquer um; Zen'oh é única, só da conta do dono e sempre em primeiro", () => {
    const r = evalIn(sandbox, `(() => {
      const donoAntes = window.ADMIN_DISCORD_ID, dono = donoAntes || 'dono-teste';
      window.ADMIN_DISCORD_ID = dono;
      const bak = state.donors;
      const a = { id:'a', number:1, name:'Dono', amount:0, active:true, linkedUserId:dono, patenteManual:'zenoh', honras:[] };
      const b = { id:'b', number:2, name:'Rico', amount:5000, active:true, linkedUserId:'outro', patenteManual:'', honras:[] };
      const c = { id:'c', number:3, name:'Fraude', amount:10, active:true, linkedUserId:'outro', patenteManual:'zenoh', honras:[] };
      const e = { id:'e', number:4, name:'Promovido', amount:5, active:true, linkedUserId:null, patenteManual:'ssj_blue', honras:[] };
      state.donors = [b, c, e, a];
      const ordem = sortedDonors(true).map(d => d.id).join(','), publica = sortedDonors().map(d => d.id).join(','), titulo = zenohTituloHtml();
      const out = {
        zenoh: patenteFor(a).key, auto: patenteFor(b).key, fraude: patenteFor(c).key, manual: patenteFor(e).key, numero: patenteFor(120).key,
        badge: patenteBadgeHtml(a, '', null).includes('patente-zenoh') && patenteBadgeHtml(a, '', null).includes('Zen'),
        ordem, publica, titulo: titulo.includes('Zen') && titulo.includes('patente-zenoh'), selDono: donorPatenteSelectHtml(a).includes('value="zenoh"'), selOutro: donorPatenteSelectHtml(b).includes('value="zenoh"'),
      };
      state.donors = bak; window.ADMIN_DISCORD_ID = donoAntes;
      return out;
    })()`);
    assert.strictEqual(r.zenoh, 'zenoh');
    assert.strictEqual(r.auto, 'anjo', 'sem patente manual vale o valor acumulado');
    assert.notStrictEqual(r.fraude, 'zenoh', "Zen'oh em conta que não é a do dono não vale");
    assert.strictEqual(r.manual, 'ssj_blue', 'a patente manual substitui a automática (5 reais viram SSJ Blue)');
    assert.strictEqual(r.numero, 'ssj_god', 'passar só o valor continua funcionando');
    assert.ok(r.badge);
    assert.ok(r.ordem.startsWith('a'), "na lista do dono (Admin), Zen'oh vem em primeiro, mesmo com valor 0");
    assert.ok(!r.publica.split(',').includes('a'), "o dono não ocupa lugar no ranking/pódio público: só o título Zen'oh");
    assert.ok(r.titulo, "o título Zen'oh aparece como faixa na Aliança Z");
    assert.ok(r.selDono && !r.selOutro, "a opção Zen'oh só aparece para a conta do dono");
  });

  await test('Admin: painel da IA do montador mostra o uso e o aviso quando o limite gratuito acaba (só o dono carrega)', async () => {
    runIn(sandbox, `window.__admIa = null; (async () => {
      const antes = { av: supabaseAvailable, sb: window.__sb, u: state.discordUser, a: state.admin };
      supabaseAvailable = true;
      state.discordUser = { id: window.ADMIN_DISCORD_ID, username: 'Dono' };
      const chamadas = [];
      const dados = { hoje: '2026-10-28', visitantes_hoje: 3, dias: [{ dia: '2026-10-28', qtd: 18 }, { dia: '2026-10-27', qtd: 4 }], avisos: [] };
      window.__sb = { client: { rpc: (nome) => { chamadas.push(nome); return Promise.resolve({ data: dados, error: null }); } } };
      state.admin = { lista: [], carregando: false, erro: '', filtro: 'pagas', busca: '' };
      await carregarIaAdmin();
      const ok = admIaHtml(), alertaOk = state.admin.iaAlerta;
      dados.avisos = [{ dia: '2026-10-28', motivo: 'limite_gemini_diario', criado_em: '2026-10-28T15:30:00Z' }];
      await carregarIaAdmin();
      const bloq = admIaHtml(), alertaBloq = state.admin.iaAlerta, tela = renderAdminTab();
      window.__sb = { client: { rpc: () => Promise.resolve({ data: null, error: { code: '42501', message: 'acesso negado' } }) } };
      state.admin.ia = null;
      await carregarIaAdmin();
      const erro = admIaHtml();
      const out = { chamadas, ok, alertaOk, bloq, alertaBloq, temSecao: tela.includes('id="admIa"') && tela.includes('IA do montador'), erro };
      supabaseAvailable = antes.av; window.__sb = antes.sb; state.discordUser = antes.u; state.admin = antes.a;
      return out;
    })().then(v => { window.__admIa = v; }, e => { window.__admIa = { erro: String(e && e.stack || e) }; });`);
    for(let i = 0; i < 50 && !evalIn(sandbox, 'window.__admIa'); i++) await new Promise(res => setTimeout(res, 50));
    const r = evalIn(sandbox, 'window.__admIa') || {};
    assert.ok(!r.erro || r.chamadas, r.erro);
    assert.deepStrictEqual(r.chamadas, ['admin_ia_status', 'admin_ia_status']);
    assert.ok(/>18</.test(r.ok) && /Ok/.test(r.ok) && !/limite gratuito da IA acabou/.test(r.ok), 'sem aviso: mostra o uso do dia e "Ok"');
    assert.strictEqual(r.alertaOk, false);
    assert.ok(/limite gratuito da IA acabou hoje/.test(r.bloq) && /Atingido/.test(r.bloq), 'com aviso: alerta vermelho e "Atingido"');
    assert.strictEqual(r.alertaBloq, true, 'o aviso liga a bolinha no menu Admin');
    assert.ok(r.temSecao, 'a aba Admin tem a seção "IA do montador"');
  });

  await test('Admin: aviso de pedidos abertos há mais de 10 min (só entre 10 min e 7 dias, sem os já pagos)', () => {
    const r = evalIn(sandbox, `(() => {
      const agora = Date.parse('2026-10-18T12:00:00Z');
      const min = m => new Date(agora - m * 60000).toISOString();
      const lista = [
        { status:'criado', criado:min(5) }, { status:'criado', criado:min(30) }, { status:'pending', criado:min(600) }, { status:'in_process', criado:min(60 * 24 * 8) },
        { status:'aprovado', criado:min(30), aprovado_em:min(20) }, { status:'rejected', criado:min(60) },
      ];
      // admAvisoAbertosHtml lê o relógio real; fixa o "agora" do teste para ele não depender do dia em que roda
      const realNow = Date.now;
      Date.now = () => agora;
      try{
        return { n: admAbertos(lista, agora), html: admAvisoAbertosHtml(lista).includes('admReconBtn'), vazio: admAvisoAbertosHtml([{ status:'aprovado', criado:min(30), aprovado_em:min(20) }]) === '' };
      } finally { Date.now = realNow; }
    })()`);
    assert.strictEqual(r.n, 2, 'só o criado de 30 min e o pending de 10 h contam');
    assert.ok(r.html && r.vazio);
  });

  await test('"Quem usa este presente": quem ainda não está no site usa o ícone da pasta Icones se existir (senão, iniciais)', () => {
    const fs = require('fs'), path = require('path');
    const r = evalIn(sandbox, `(() => {
      const bak = nvIconeVer, bakC = state.characters;
      state.characters = bakC.filter(x => x.name !== 'Vegeta Hakaishin');   // simula quem ainda não está no site
      nvIconeVer = { 'vegeta-hakaishin': 'abc123' };
      const gift = AFFINITY_CHAR_GIFTS['Vegeta Hakaishin'][0];
      const com = affinityPopHtml(gift, '');
      nvIconeVer = {};
      const sem = affinityPopHtml(gift, '');
      nvIconeVer = bak; state.characters = bakC;
      return { com: com.includes('icones/vegeta-hakaishin.webp?v=abc123'), sem: !sem.includes('vegeta-hakaishin.webp') && sem.includes('ini') };
    })()`);
    assert.ok(r.com && r.sem);
    assert.ok(fs.existsSync(path.join(__dirname, 'icones', 'vegeta-hakaishin.webp')), 'o ícone do Vegeta Hakaishin deveria existir');
  });

  await test('Guia de Assistência: calculadora de poções (EXP exata, mistura sem desperdício e sobra no nível máximo)', () => {
    const fs = require('fs'), path = require('path');
    const json = fs.readFileSync(path.join(__dirname, 'guias', 'guias.json'), 'utf8');
    const r = evalIn(sandbox, `(() => {
      const g = JSON.parse(${JSON.stringify(json)}).guias.find(x => x.id === 'assistencia');
      const b = g.secoes.flatMap(s => s.blocos).find(x => x.t === 'calc');
      return { a: guideCalcAssist(b, 'R', 1, 0, 2), b: guideCalcAssist(b, 'SSR', 1, 100, 3), c: guideCalcAssist(b, 'R', 38, 0, 39), d: guideCalcAssist(b, 'SR', 5, 0, 5), tot: guideCalcAssist(b, 'SSR', 1, 0, 39).need, html: guideCalcHtml(b) };
    })()`);
    assert.strictEqual(r.a.need, 120); assert.deepStrictEqual(r.a.mix, [0, 1, 4]); assert.strictEqual(r.a.sobra, 8);
    assert.strictEqual(r.b.need, 180 + 360 - 100); assert.strictEqual(r.tot, 1909380);
    assert.ok(r.c.max, 'último nível: a sobra se perde'); assert.ok(r.d.erro);
    assert.ok(/data-calc=/.test(r.html) && /data-cf="ate"/.test(r.html));
  });

  await test('Guia de Afinidade: calculadora de comidas (exata entre estágios, estimada no meio, nada perdido)', () => {
    const fs = require('fs'), path = require('path');
    const json = fs.readFileSync(path.join(__dirname, 'guias', 'guias.json'), 'utf8');
    const r = evalIn(sandbox, `(() => {
      const g = JSON.parse(${JSON.stringify(json)}).guias.find(x => x.id === 'afinidade');
      const b = g.secoes.flatMap(s => s.blocos).find(x => x.t === 'calc');
      return { dS: guideCalcAfin(b, 0, 0, 0, 4, 0), dB: guideCalcAfin(b, 0, 0, 0, 2, 0), meio: guideCalcAfin(b, 0, 7, 12, 2, 30), volta: guideCalcAfin(b, 3, 0, 0, 1, 0), full: guideCalcAfin(b, 0, 0, 0, 6, 100), html: guideCalcHtml(b) };
    })()`);
    assert.strictEqual(r.dS.need, 19800); assert.deepStrictEqual(r.dS.mix, [329, 3, 0]); assert.ok(r.dS.exato && r.dS.sobra === 0);
    assert.strictEqual(r.dB.need, 3300); assert.deepStrictEqual(r.dB.mix, [54, 3, 0]);
    assert.strictEqual(r.full.need, 78300); assert.ok(!r.meio.exato && r.meio.need > 0 && r.meio.need > 5000 && r.meio.need < 6150); assert.ok(r.volta.erro);
    assert.ok(/data-calc=/.test(r.html) && /data-cf="nate"/.test(r.html));
  });

  await test('Guia de Assistência: cartões dos 14 apoios agrupados por custo e ícone junto do nome nos textos e tabelas', () => {
    const fs = require('fs'), path = require('path');
    const json = fs.readFileSync(path.join(__dirname, 'guias', 'guias.json'), 'utf8');
    const r = evalIn(sandbox, `(() => {
      const guiasAntes = guiasData;
      guiasData = JSON.parse(${JSON.stringify(json)});
      const g = guiasData.guias.find(x => x.id === 'assistencia');
      const bloco = g.secoes.flatMap(s => s.blocos).find(b => b.t === 'apoios');
      guideChips = guideChipsFor(g);
      const html = guideBlockHtml(bloco);
      const texto = guideBlockHtml({ t:'p', x:'Vovó Uranai e Satan ativam o Livro; Piccolo não.' });
      const tabela = guideBlockHtml({ t:'table', head:['Grupo'], rows:[['Jebit / Tao Pai Pai']] });
      const seguro = guideBlockHtml({ t:'p', x:'<img src=x onerror=1> Satan' });
      guideChips = null; guiasData = guiasAntes;
      const semChips = guideBlockHtml({ t:'p', x:'Satan' });
      return { itens: bloco.itens.map(i => i.slug), cartoes: (html.match(/class="kz-ap-card"/g) || []).length, grupos: (html.match(/fragmentos para compor/g) || []).length,
        chips: (texto.match(/kz-ap-chip/g) || []).length, tabela: (tabela.match(/kz-ap-chip/g) || []).length, seguro: !seguro.includes('<img src=x'), semChips: !semChips.includes('kz-ap-chip') };
    })()`);
    assert.strictEqual(r.cartoes, 14); assert.strictEqual(r.grupos, 3);
    assert.strictEqual(r.chips, 3, 'Vovó Uranai, Satan e Piccolo ganham ícone'); assert.strictEqual(r.tabela, 2);
    assert.ok(r.seguro, 'o texto continua escapado (nada de HTML solto)'); assert.ok(r.semChips, 'guias sem catálogo de apoios não mudam');
    r.itens.forEach(sl => ['', '-icone', '-arte', '-habilidade'].forEach(suf => assert.ok(fs.existsSync(path.join(__dirname, 'guias', 'img', 'assistencia', sl + suf + '.webp')), sl + suf + ' deveria existir')));
  });

  console.log(String.fromCharCode(10) + '[Estrutura: arquivos, rotas, offline, SEO]');

  await test('links por aba e guerreiro (#/guerreiro/<nome>, #/combos) são lidos e inválidos são ignorados', () => {
    const r = evalIn(sandbox, `(() => ({
      a: parseRouteHash('#/guerreiro/goku-ssgss'), b: parseRouteHash('#/combos'), c: parseRouteHash('#/admin'), d: parseRouteHash('#/guerreiro/<script>'), e: parseRouteHash(''),
      f: parseRouteHash('#guia-x'), g: !!state.characters.find(c => slug(c.name) === 'goku-ssgss'),
    }))()`);
    assert.deepStrictEqual(r.a, { tab:'chars', char:'goku-ssgss' });
    assert.deepStrictEqual(r.b, { tab:'combos' });
    assert.strictEqual(r.c, null, 'a aba Admin não vira link público');
    assert.strictEqual(r.d, null); assert.strictEqual(r.e, null);
    assert.deepStrictEqual(r.f, { tab:'guias', guide:'x' }, 'o link de um guia abre o guia');
    assert.ok(r.g);
  });

  await test('histórico do site: aba, ficha, guia e post viram endereços (Voltar do navegador desfaz a ação) e o cabeçalho do celular é enxuto', () => {
    const fs = require('fs'), path = require('path');
    const r = evalIn(sandbox, `(() => {
      const bak = { tab: state.tab, v: state.viewingCharId, g: state.guideId, p: state.communityOpenPost };
      const out = {};
      state.tab = 'combos'; state.viewingCharId = null; out.aba = routeHashFor();
      state.tab = 'chars'; state.viewingCharId = state.characters[0].id; out.ficha = routeHashFor();
      state.viewingCharId = null; state.tab = 'guias'; state.guideId = 'assistencia'; out.guia = routeHashFor();
      state.guideId = null; out.guias = routeHashFor();
      state.tab = 'comunidade'; state.communityOpenPost = '12345678-1234-1234-1234-123456789abc'; out.post = routeHashFor();
      state.communityOpenPost = '<script>'; out.postRuim = routeHashFor();
      state.tab = 'admin'; out.admin = routeHashFor();
      const ap = parseRouteHash('#/comunidade/12345678-1234-1234-1234-123456789abc'); out.parse = ap;
      state.tab = bak.tab; state.viewingCharId = bak.v; state.guideId = bak.g; state.communityOpenPost = bak.p;
      return out;
    })()`);
    assert.strictEqual(r.aba, '#/combos'); assert.ok(/^#\/guerreiro\/[a-z0-9-]+$/.test(r.ficha));
    assert.strictEqual(r.guia, '#guia-assistencia'); assert.strictEqual(r.guias, '#/guias');
    assert.strictEqual(r.post, '#/comunidade/12345678-1234-1234-1234-123456789abc'); assert.strictEqual(r.postRuim, '#/comunidade');
    assert.strictEqual(r.admin, '', 'o Admin não vira link');
    assert.deepStrictEqual(r.parse, { tab:'comunidade', post:'12345678-1234-1234-1234-123456789abc' });
    const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
    assert.ok(/history\.pushState/.test(app) && /addEventListener\('hashchange'/.test(app), 'cada ação entra no histórico e Voltar/Avançar são tratados');
    const css = fs.readFileSync(path.join(__dirname, 'visual-novo.css'), 'utf8');
    assert.ok(/max-width:700px\)\{\s*html\.vis-novo \.kz-menu-btn\{display:none;\}/.test(css), 'no celular não há botão de menu no topo (a barra de baixo tem o MAIS)');
    assert.ok(/kz-header-discord-btn \.kz-discord-txt\{display:none;\}/.test(css), 'no celular o Discord é só o ícone');
  });

  await test('Combos: formação do topo editável (arrastar, × e vaga vazia) e quem está em campo sobe no elenco; arrastar com o dedo existe', () => {
    const fs = require('fs'), path = require('path');
    const r = evalIn(sandbox, `(() => {
      const bak = [...state.team];
      const ids = state.characters.slice(0, 3).map(c => c.id);
      state.team = [null, ids[2], null, ids[0], null, null];
      const edit = nvLineupHtml(state.team, false, true), leitura = nvLineupHtml(state.team);
      const ordem = renderRosterList('').match(/data-id="([^"]+)"/g).slice(0, 3).map(x => x.slice(9, -1));
      state.team = bak;
      return { ids, edit, leitura, ordem };
    })()`);
    assert.strictEqual((r.edit.match(/draggable="true"/g) || []).length, 2, 'só as casas ocupadas arrastam');
    assert.strictEqual((r.edit.match(/data-remove-slot=/g) || []).length, 2, 'um × por guerreiro');
    assert.strictEqual((r.edit.match(/class="ln empty"/g) || []).length, 4, 'as 4 vagas vazias aceitam toque');
    assert.ok(!/data-remove-slot|draggable="true"/.test(r.leitura), 'a faixa de leitura (Comunidade) continua sem editar');
    assert.deepStrictEqual(r.ordem.slice(0, 2), [r.ids[2], r.ids[0]], 'quem está em campo vem primeiro, na ordem das casas');
    const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
    assert.ok(/touchDragDrop/.test(app) && /addEventListener\('touchstart'/.test(app) && /dispatchEvent/.test(app) && /'dragstart'/.test(app), 'o arrasto com o dedo (Tier List, casas, elenco) está ligado');
    assert.ok(/\.kz-slot, \.kz-nv-lineup\.edit \.ln/.test(app), 'as casas da faixa usam os mesmos handlers das casas de baixo');
  });

  await test('busca acha pelo texto das habilidades (sem acento/maiúscula, a partir de 3 letras), mostra o trecho e põe quem tem no nome primeiro', () => {
    const r = evalIn(sandbox, `(() => {
      const bak = state.filters.search;
      const q = t => { state.filters.search = t; return getFilteredChars().map(c => c.name); };
      const bloqueio = q('bloqueio'), maiusc = q('BLOQUEIO'), curta = q('ab'), vegeta = q('vegeta');
      const c0 = state.characters.find(c => c.name === bloqueio[0]);
      const trecho = buscaTrecho(c0, 'bloqueio');
      state.filters.search = 'bloqueio'; const html = renderCharCardNovo(c0); state.filters.search = 'vegeta';
      const nome = state.characters.find(c => c.name === vegeta[0]); const semTrecho = renderCharCardNovo(nome);
      state.filters.search = bak;
      return { n: bloqueio.length, igual: bloqueio.join() === maiusc.join(), curta: curta.length, vegeta: vegeta.slice(0, 3), trecho: trecho && trecho.rot, html: html.includes('kz-card-hit') && html.includes('<mark>'), semTrecho: !semTrecho.includes('kz-card-hit'), total: state.characters.length };
    })()`);
    assert.ok(r.n >= 5 && r.n < r.total, 'bloqueio acha vários guerreiros, não todos (' + r.n + ')');
    assert.ok(r.igual, 'maiúscula não muda o resultado');
    assert.ok(r.curta < r.total, 'busca de 2 letras não varre o texto das habilidades');
    assert.ok(r.vegeta.every(n => /Vegeta|Vegetto/.test(n)), 'quem tem o nome no resultado vem antes: ' + r.vegeta.join());
    assert.ok(r.trecho && r.html && r.semTrecho, 'o cartão mostra o trecho só quando achou pelo texto da habilidade');
  });

  await test('Guia de Acessórios: dicas de uso por conjunto (cartões com exemplos clicáveis) e a imagem informativa', () => {
    const fs = require('fs'), path = require('path');
    const json = fs.readFileSync(path.join(__dirname, 'guias', 'guias.json'), 'utf8');
    const r = evalIn(sandbox, `(() => {
      const antes = guiasData;
      guiasData = JSON.parse(${JSON.stringify(json)});
      const g = guiasData.guias.find(x => x.id === 'acessorios');
      const bloco = g.secoes.flatMap(s => s.blocos).find(b => b.t === 'conjuntos');
      const html = guideBlockHtml(bloco);
      const busca = guideBlocksText([bloco]);
      const temImg = g.secoes.flatMap(s => s.blocos).some(b => b.t === 'img' && /acessorios-quem-usa/.test(b.src));
      const notas = g.secoes.flatMap(s => s.blocos).filter(b => b.t === 'note' && /^Dicas de jogadores/.test(b.x)).length;
      guiasData = antes;
      const extra = guideBlockHtml({ t:'conjuntos', itens:[{ n:'99', nome:'Teste', efeito:'x', quem:'y', icone:'guias/img/ac/01-1.webp', ex:[{ nome:'Fulano Inexistente', semFicha:true }, { nome:'Shenlong', apoio:'shenlong' }, { texto:'Qualquer um' }] }] });
      return { n: bloco.itens.length, cartoes: (html.match(/class="kz-cj-card"/g) || []).length, botoes: (html.match(/data-guia-char=/g) || []).length,
        semFicha: extra.includes('Ainda não está no site'), apoio: extra.includes('assistencia/shenlong-icone') && extra.includes('Qualquer um'), busca: /Cápsula/.test(busca) && /roubo de vida/.test(busca), temImg, notas, nomes: bloco.itens.map(i => i.nome) };
    })()`);
    assert.strictEqual(r.n, 11); assert.strictEqual(r.cartoes, 11);
    assert.ok(r.nomes.includes('Cobra Espiritual'), 'os 11 conjuntos têm dica');
    assert.ok(r.botoes >= 15, 'os guerreiros dos exemplos abrem a ficha (' + r.botoes + ')');
    assert.ok(r.semFicha && r.apoio && r.busca);
    assert.ok(!r.temImg && r.notas === 1, 'a seção não repete a imagem (ela é só um arquivo para compartilhar) e a nota aparece uma vez, não várias');
    assert.ok(r.nomes.includes('Zenoh') && r.nomes.includes('Escola da Tartaruga'));
  });

  await test('Ataque Combinado que "pode ser ativado duas vezes por rodada" (Goku Instinto) entra 2 vezes na mesma cadeia; os outros só 1', () => {
    const r = evalIn(sandbox, `(() => {
      const by = n => state.characters.find(c => c.name === n);
      const gi = by('Goku Instinto'), vegetto = by('Vegetto SSGSS'), frost = by('Frost');
      const bak = state.team;
      state.team = [vegetto.id, gi.id, frost.id, null, null, null];
      const ab = ['skill', 'supreme'].find(k => (vegetto[k].effects || []).includes('elevacao_baixa'));
      const cadeia = simulateCombo(vegetto.id, ab);
      const usos = cadeia.map(x => x.char.name + (x.abilityKey === 'combo' ? '#' + x.uso : ''));
      const max = comboMaxFor(state.team);
      const html = renderAtkSection(vegetto.id, ab);
      state.team = bak;
      return { usosGi: comboUsos(gi), outros: state.characters.filter(c => c.id !== gi.id && comboUsos(c) !== 1).length, usos, perChain: max.perChain, ui: /2ª ativação/.test(html) };
    })()`);
    assert.strictEqual(r.usosGi, 2); assert.strictEqual(r.outros, 0, 'só o Goku Instinto tem a frase hoje');
    assert.deepStrictEqual(r.usos, ['Vegetto SSGSS', 'Goku Instinto#1', 'Frost#1', 'Goku Instinto#2'], 'Elevação Baixa → Instinto → Empurrão → Frost → Elevação Baixa → Instinto de novo');
    assert.strictEqual(r.perChain, 4, 'o teto da equipe conta a segunda entrada (3 guerreiros + 1)');
    assert.ok(r.ui, 'a cadeia mostra "2ª ativação"');
  });

  await test('Sinergias do Goku Instinto: Saiyajin, Maligno, Tropa do Orgulho e Fusão (precisa de 2 ou mais do grupo)', () => {
    const r = evalIn(sandbox, `(() => {
      const bak = state.team;
      const by = n => state.characters.find(c => c.name === n).id;
      const gi = by('Goku Instinto');
      const txt = team => { state.team = team; return synergyReport(team).ativos.filter(a => a.nome === 'Goku Instinto').map(a => a.txt); };
      const orgulho = txt([gi, by('Jiren'), by('Toppo'), null, null, null]);
      const orgulho2 = txt([gi, by('Jiren'), null, null, null, null]);
      const fusao = txt([gi, by('Gotenks'), by('Gogeta SS4'), null, null, null]);
      const malignos = state.characters.filter(c => (c.tags || []).includes('Guerreiro Maligno')).slice(0, 2).map(c => c.id);
      const maligno = txt([gi, ...malignos, null, null, null]);
      state.team = bak;
      return { orgulho, orgulho2, fusao, maligno, grupo: !!SYNERGY_GROUPS.orgulho };
    })()`);
    assert.ok(r.orgulho.some(t => /Tropa do Orgulho/.test(t)), 'com 2 da Tropa do Orgulho o bônus aparece');
    assert.ok(!r.orgulho2.some(t => /Tropa do Orgulho/.test(t)), 'com só 1 não aparece');
    assert.ok(r.fusao.some(t => /Fusão/.test(t)) && r.maligno.some(t => /Malignos/.test(t)));
    assert.ok(r.grupo);
  });

  await test('versão do site: SITE_VERSAO existe, vai para os registros de erro e o rodapé avisa que é Alpha', () => {
    const fs = require('fs'), path = require('path');
    const v = evalIn(sandbox, 'SITE_VERSAO');
    assert.ok(/^\d+\.\d+(\.\d+)?( [A-Za-z]+)?$/.test(v), 'formato da versão: ' + v);
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.ok(/class="kz-versao"/.test(html) && /data-versao/.test(html) && /fase de testes/.test(html), 'o rodapé tem o aviso de versão em testes');
    const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
    assert.ok(/versao: SITE_VERSAO/.test(app), 'o registro de erros leva a versão');
  });

  await test('build em dia: ?v= dos arquivos, versão do offline, uma página por guerreiro e sitemap (rode node build.js)', () => {
    const { execFileSync } = require('child_process');
    try{ execFileSync(process.execPath, [require('path').join(__dirname, 'build.js'), '--check'], { stdio:'pipe' }); }
    catch(e){ assert.fail('build desatualizado — rode: node build.js ' + String(e.stderr || e.stdout || e.message).slice(0, 600)); }
  });

  await test('modo offline: sw.js só cuida do próprio site, não mexe em Supabase/Mercado Pago, e termos/robots/404 existem', () => {
    const fs = require('fs'), path = require('path');
    const sw = fs.readFileSync(path.join(__dirname, 'sw.js'), 'utf8');
    assert.ok(/url\.origin !== self\.location\.origin\) return/.test(sw), 'endereços de fora (Supabase, Mercado Pago) não podem passar pelo cache');
    assert.ok(/req\.method !== 'GET'\) return/.test(sw), 'só GET é guardado');
    assert.ok(/const VERSION = '[0-9a-f]{8}'/.test(sw) && /PRECACHE = \[/.test(sw));
    ['termos.html', 'robots.txt', '404.html', 'sitemap.xml'].forEach(f => assert.ok(fs.existsSync(path.join(__dirname, f)), f + ' deveria existir'));
    const sm = fs.readFileSync(path.join(__dirname, 'sitemap.xml'), 'utf8');
    assert.ok(sm.includes('https://zenkyo.com.br/p/goku-ssgss.html') && sm.includes('termos.html'));
    const termos = fs.readFileSync(path.join(__dirname, 'termos.html'), 'utf8');
    assert.ok(/7 dias/.test(termos) && /Zen'oh/.test(termos) && /Mercado Pago/.test(termos));
  });

  console.log('\n[Doar / ranking de apoiadores]');

  await test('elenco padrão de doadores começa vazio (nunca inventar apoiador)', () => {
    assert.deepStrictEqual(evalIn(sandbox, 'DEFAULT_DONORS'), []);
  });

  await test('aba Doar renderiza sem erro; ranking mostra 5 e expande até 10 (sem widget flutuante)', () => {
    const r = evalIn(sandbox, `(() => {
      const out = {};
      out.vazio = renderDoarTab().length;
      state.donors = Array.from({length:12}, (_, i) => ({id:'d'+i, name:'Apoiador'+String(i+1).padStart(2,'0'), amount:1000 - i*10, active:true}));
      state.rankingAberto = false; const f = renderDoarTabNovo();
      state.rankingAberto = true; const a = renderDoarTabNovo();
      state.donors = []; state.rankingAberto = false;
      const n = h => new Set(h.match(/Apoiador[0-9][0-9]/g) || []).size;
      return { vazio: out.vazio, fechado: n(f), aberto: n(a), botaoF: f.includes('id="rankingToggle"'), botaoA: a.includes('Mostrar menos'), widget: typeof renderDonorWidget };
    })()`);
    assert.ok(r.vazio > 200);
    assert.strictEqual(r.widget, 'undefined', 'widget flutuante foi removido');
    assert.ok(r.botaoF && r.botaoA);
    assert.ok(r.fechado >= 5 && r.fechado < r.aberto, 'fechado mostra o top 5, aberto vai além');
    assert.ok(r.aberto >= 10 && !JSON.stringify(r).includes('Apoiador11'));
  });

  await test('adicionar e remover apoiador persiste no storage', async () => {
    runIn(sandbox, "state.donors = []; state.donors.push({id:'dx', name:'Teste', amount:12.5}); saveDonors();");
    await new Promise(r => setTimeout(r, 20));
    let saved = JSON.parse(evalIn(sandbox, "localStorage.getItem('kiai_donors')"));
    assert.deepStrictEqual(saved, [{id:'dx', name:'Teste', amount:12.5}]);
    runIn(sandbox, "state.donors = state.donors.filter(d => d.id !== 'dx'); saveDonors();");
    await new Promise(r => setTimeout(r, 20));
    saved = JSON.parse(evalIn(sandbox, "localStorage.getItem('kiai_donors')"));
    assert.deepStrictEqual(saved, []);
  });

  console.log('\n[Patentes, Trilha de Honra e perfil da Aliança Z]');

  await test('patenteFor segue os limiares corretos, do Guerreiro Z ao Anjo', () => {
    const r = evalIn(sandbox, `[0, 19.99, 20, 49.99, 50, 99.99, 100, 199.99, 200, 349.99, 350, 599.99, 600, 999.99, 1000, 10000].map(v => patenteFor(v).key)`);
    assert.deepStrictEqual(r, [
      'guerreiro_z','guerreiro_z','saiyajin','saiyajin','ssj','ssj',
      'ssj_god','ssj_god','ssj_blue','ssj_blue','ultra','ultra',
      'deus_destruicao','deus_destruicao','anjo','anjo',
    ]);
  });

  await test('renderDoarTab mostra as 8 Patentes e as 4 Honras da trilha', () => {
    const html = evalIn(sandbox, 'renderDoarTab()');
    ['Guerreiro Z','Saiyajin','Super Saiyajin','Super Saiyajin God','Super Saiyajin Blue','Ultra Instinto','Deus da Destruição','Anjo'].forEach(label => {
      assert.ok(html.includes(label), `faltou a Patente "${label}"`);
    });
    Object.values(evalIn(sandbox, 'HONOR_BADGES')).forEach(h => {
      assert.ok(html.includes(h.label), `faltou a Honra "${h.label}"`);
    });
  });

  await test('patenteLook: Ultra aceita só as formas válidas e escolhe cor; Anjo escolhe cor (só #rrggbb) ou usa a padrão', () => {
    const r = evalIn(sandbox, `(() => {
      const forma = v => patenteLook(400, { patenteForma: v }).label;
      const cor = v => patenteLook(1500, { patenteCor: v }).style;
      return {
        beast: forma('Beast'), ego: forma('Ultra Ego'), invalida: forma('Sei lá'), semPerfil: patenteLook(400, null).label,
        outraPatenteIgnoraForma: patenteLook(60, { patenteForma: 'Beast' }).label,
        corOk: cor('#ff0000'), corPadrao: cor(''), corInjetada: cor('red;background:url(x)'),
        badge: patenteBadgeHtml(400, '', { patenteForma: 'Ultra Ego' }),
        badgeAnjo: patenteBadgeHtml(1500, '', { patenteCor: '#00ff00' }),
        corOutraPatente: patenteLook(60, { patenteCor: '#00ff00' }).style,
        ultraComCor: patenteLook(400, { patenteForma: 'Beast', patenteCor: '#ff00ff' }),
        ultraPadrao: patenteLook(400, null).style,
      };
    })()`);
    assert.strictEqual(r.beast, 'Beast');
    assert.strictEqual(r.ego, 'Ultra Ego');
    assert.strictEqual(r.invalida, 'Ultra Instinto', 'forma desconhecida volta pro nome da patente');
    assert.strictEqual(r.semPerfil, 'Ultra Instinto');
    assert.strictEqual(r.outraPatenteIgnoraForma, 'Super Saiyajin', 'só a patente Ultra tem formas');
    assert.ok(r.corOk.startsWith('--pc:255,0,0;'), 'cor escolhida vira variável de CSS (' + r.corOk + ')');
    assert.ok(r.corPadrao.startsWith('--pc:232,241,255;'), 'sem cor escolhida usa a padrão do Anjo');
    assert.ok(r.corPadrao === r.corInjetada, 'texto que não é #rrggbb é ignorado (nada vira CSS solto)');
    assert.ok(r.badge.includes('Ultra Ego') && r.badge.includes('patente-ultra'));
    assert.ok(r.badgeAnjo.includes('--pc:0,255,0;') && r.badgeAnjo.includes('patente-anjo'));
    assert.strictEqual(r.corOutraPatente, '', 'só Ultra Instinto e Anjo escolhem cor');
    assert.strictEqual(r.ultraComCor.label, 'Beast');
    assert.ok(r.ultraComCor.style.startsWith('--pc:255,0,255;'), 'Ultra: forma E cor escolhidas');
    assert.ok(r.ultraPadrao.startsWith('--pc:140,180,255;'), 'Ultra sem cor escolhida usa o azul prateado padrão');
  });

  await test('Perfil mostra a escolha de forma (patente Ultra) ou de cor (Anjo) só pra quem tem apoio vinculado a esse login', () => {
    const r = evalIn(sandbox, `(() => {
      supabaseAvailable = true;
      window.__sb = { client: {} };
      state.discordUser = { id: 'u1', username: 'Fulano' };
      state.myProfile = blankProfile();
      const semApoio = renderPerfilTab();
      state.donors = [{ id:'d1', number:1, name:'Fulano', amount:400, honras:[], active:true, linkedUserId:'u1' }];
      const ultra = renderPerfilTab();
      state.donors = [{ id:'d1', number:1, name:'Fulano', amount:1200, honras:[], active:true, linkedUserId:'u1' }];
      const anjo = renderPerfilTab();
      state.donors = [{ id:'d1', number:1, name:'Fulano', amount:60, honras:[], active:true, linkedUserId:'u1' }];
      const ssj = renderPerfilTab();
      state.donors = []; state.discordUser = null; state.myProfile = null;
      supabaseAvailable = false; window.__sb = undefined;
      return { semApoio, ultra, anjo, ssj };
    })()`);
    assert.ok(!r.semApoio.includes('perfilPatenteForma') && !r.semApoio.includes('perfilPatenteCor'));
    assert.ok(r.ultra.includes('perfilPatenteForma') && r.ultra.includes('Ultra Ego') && r.ultra.includes('Beast') && r.ultra.includes('perfilPatenteCor'), 'Ultra Instinto escolhe forma e cor');
    assert.ok(r.anjo.includes('perfilPatenteCor') && !r.anjo.includes('perfilPatenteForma'), 'Anjo escolhe só a cor');
    assert.ok(!r.ssj.includes('perfilPatenteForma') && !r.ssj.includes('perfilPatenteCor') && r.ssj.includes('Super Saiyajin'));
    assert.ok(!r.ultra.includes('perfilAvatarSelect'), 'avatar por guerreiro continua desligado');
  });

  await test('sem Supabase configurado, o painel de admin fica aberto (compatível com o que já existia)', () => {
    assert.strictEqual(evalIn(sandbox, 'isSupabaseConfigured()'), false);
    assert.strictEqual(evalIn(sandbox, 'isDonorAdmin()'), true);
    assert.ok(evalIn(sandbox, 'renderAdminTab()').includes('id="addDonorBtn"'));
  });

  await test('com Supabase "configurado", só quem bate com ADMIN_DISCORD_ID vê o painel de admin', () => {
    const r = evalIn(sandbox, `(() => {
      supabaseAvailable = true;
      window.__sb = { client: {} };
      const withoutLogin = { admin: isDonorAdmin(), hasPanel: renderAdminTab().includes('id="addDonorBtn"') };
      state.discordUser = { id: 'outro-uid', username: 'Fulano' };
      const wrongUser = { admin: isDonorAdmin(), hasPanel: renderAdminTab().includes('id="addDonorBtn"') };
      state.discordUser = { id: window.ADMIN_DISCORD_ID, username: 'Dono' };
      const rightUser = { admin: isDonorAdmin(), hasPanel: renderAdminTab().includes('id="addDonorBtn"') };
      state.discordUser = null;
      supabaseAvailable = false;
      window.__sb = undefined;
      return { withoutLogin, wrongUser, rightUser };
    })()`);
    assert.deepStrictEqual(r.withoutLogin, { admin:false, hasPanel:false });
    assert.deepStrictEqual(r.wrongUser, { admin:false, hasPanel:false });
    assert.deepStrictEqual(r.rightUser, { admin:true, hasPanel:true });
  });

  await test('número permanente do apoiador nunca é reaproveitado, mesmo depois de remover alguém', () => {
    const r = evalIn(sandbox, `(() => {
      state.donors = [];
      state.nextDonorNumber = 1;
      const a = { id:'a', number: state.nextDonorNumber++, name:'A', amount:10, honras:[] };
      const b = { id:'b', number: state.nextDonorNumber++, name:'B', amount:20, honras:[] };
      state.donors.push(a, b);
      state.donors = state.donors.filter(d => d.id !== 'a'); // remove o primeiro
      const c = { id:'c', number: state.nextDonorNumber++, name:'C', amount:5, honras:[] };
      state.donors.push(c);
      const numbers = state.donors.map(d => d.number);
      state.donors = []; state.nextDonorNumber = 1;
      return numbers;
    })()`);
    assert.deepStrictEqual(r, [2, 3], 'o 3º apoiador deveria ganhar o número 3, não reaproveitar o 1 da pessoa removida');
  });

  await test('apoiador sem dinheiro mas com Honra ainda aparece no mural, sem Patente de apoio pago', () => {
    const html = evalIn(sandbox, `(() => {
      state.donors = [{id:'h1', number:1, name:'Ajudante', amount:0, honras:['cacador_erros']}];
      const out = renderDoarTab();
      state.donors = [];
      return out;
    })()`);
    assert.ok(html.includes('Ajudante'));
    assert.ok(html.includes('Guerreiro Z'), 'amount 0 cai na Patente-base (Guerreiro Z), não fica sem nenhuma');
  });

  await test('popup de perfil mostra citação, Discord, link e Honras quando presentes; e nada quando ausentes', () => {
    const r = evalIn(sandbox, `(() => {
      const full = donorProfileModalHtml({id:'p1', number:7, name:'Perfil Completo', amount:60, quote:'Rumo ao topo!', discord:'user#1234', link:'https://x.com/user', honras:['mestre_kame'], active:true});
      const simple = donorProfileModalHtml({id:'p2', number:8, name:'Perfil Simples', amount:5, honras:[], active:true});
      return { full, simple };
    })()`);
    assert.ok(r.full.includes('Rumo ao topo!') && r.full.includes('user#1234') && r.full.includes('x.com/user') && r.full.includes('Mestre Kame'));
    assert.ok(!r.simple.includes('kz-profile-quote'), 'sem citação não deveria renderizar o bloco de citação');
  });

  console.log('\n[Comunidade: times e tier lists compartilhados]');

  await test('sanitizeCommunityData: aceita o formato certo e descarta lixo/injeção vindos do banco', () => {
    const r = evalIn(sandbox, `(() => ({
      time: sanitizeCommunityData('team', { team: ['c_a', null, 'c_b'] }),
      timeSujo: sanitizeCommunityData('team', { team: ['<img src=x onerror=alert(1)>', 'c_ok', 7, 'a'.repeat(200)] }),
      timeVazio: sanitizeCommunityData('team', { team: [null, null] }),
      timeErrado: sanitizeCommunityData('team', { team: 'c_a' }),
      tipoDesconhecido: sanitizeCommunityData('outro', { team: ['c_a'] }),
      tier: sanitizeCommunityData('tierlist', { tiers: [
        { label: 'S'.repeat(40), color: 'red;background:url(x)', items: ['c_a', '<b>', 'c_b'] },
        { label: 'Vazio', color: '#112233', items: [] },
        { label: 'A', color: '#AABBCC', items: ['c_c'] },
      ] }),
      tierSemNada: sanitizeCommunityData('tierlist', { tiers: [{ label: 'S', color: '#112233', items: [] }] }),
      tierMuitos: sanitizeCommunityData('tierlist', { tiers: Array.from({length: 30}, (_, i) => ({ label: 'T' + i, color: '#112233', items: ['c_a'] })) }),
    }))()`);
    assert.deepStrictEqual(r.time.team, ['c_a', null, 'c_b', null, null, null]);
    assert.deepStrictEqual(r.timeSujo.team, [null, 'c_ok', null, null, null, null], 'ids com HTML, números e textos gigantes viram vazio');
    assert.strictEqual(r.timeVazio, null);
    assert.strictEqual(r.timeErrado, null);
    assert.strictEqual(r.tipoDesconhecido, null);
    assert.strictEqual(r.tier.tiers.length, 2, 'rank sem ninguém é descartado');
    assert.strictEqual(r.tier.tiers[0].label.length, 16, 'nome do rank é cortado');
    assert.strictEqual(r.tier.tiers[0].color, '#5b7fa6', 'cor que não é #rrggbb vira a padrão (nada vira CSS solto)');
    assert.deepStrictEqual(r.tier.tiers[0].items, ['c_a', 'c_b']);
    assert.strictEqual(r.tierSemNada, null);
    assert.strictEqual(r.tierMuitos.tiers.length, 10, 'no máximo 10 ranks');
  });

  await test('communityShareData: time vem da Coleção (2+ guerreiros adquiridos, com o nível de estrela de cada um); tier list precisa de 3+ classificados', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.team, state.tierList, state.collection];
      const ids = state.characters.slice(0, 5).map(c => c.id);
      state.collection = { [ids[0]]: { owned: true, level: 7 }, [ids[1]]: { owned: true, level: 3 }, [ids[2]]: { owned: false, level: 9 } };
      const um = communityShareData('team', { team: [ids[0]] });
      const naoAdquirido = communityShareData('team', { team: [ids[0], ids[2]] });
      const dois = communityShareData('team', { team: [ids[0], ids[1], ids[2], ids[3]] });
      const semCompose = communityShareData('team');
      state.tierList = { tiers: [{ id:'t1', label:'S', color:'#d65a44', items:[ids[0], ids[1]] }], unranked: [] };
      const doisTier = communityShareData('tierlist');
      state.tierList = { tiers: [{ id:'t1', label:'S', color:'#d65a44', items:[ids[0], ids[1]] }, { id:'t2', label:'A', color:'#c9a24b', items:[ids[2], 'id-que-nao-existe'] }], unranked: [] };
      const tres = communityShareData('tierlist');
      state.team = bk[0]; state.tierList = bk[1];
      state.collection = bk[2];
      return { um, naoAdquirido, dois, semCompose, doisTier, tres: tres && tres.tiers.map(x => x.items.length) };
    })()`);
    assert.strictEqual(r.um, null);
    assert.strictEqual(r.naoAdquirido, null, 'guerreiro que não está adquirido na Coleção não entra no time');
    assert.strictEqual(r.semCompose, null);
    assert.ok(r.dois && r.dois.team.filter(Boolean).length === 2, 'só os 2 adquiridos entram');
    assert.deepStrictEqual(Object.values(r.dois.levels).sort(), [3, 7], 'cada um leva o nível de estrela que tem na Coleção');
    assert.strictEqual(r.doisTier, null);
    assert.deepStrictEqual(r.tres, [2, 1], 'ids inexistentes não são publicados');
  });

  await test('aba Comunidade: sem Supabase explica; com posts escapa HTML, filtra, ordena por curtidas e busca por guerreiro', () => {
    const r = evalIn(sandbox, `(() => {
      const semBanco = renderComunidadeTab();
      supabaseAvailable = true;
      window.__sb = { client: {} };
      const bk = [state.communityPosts, state.communityLoaded];
      const a = state.characters[0], b = state.characters[1];
      const mkRow = (id, kind, title, likes, when, data, author) => ({ id, user_id:'u-' + id, kind, title, description:'desc ' + id, data, author_name: author || 'Autor ' + id, created_at: when, community_likes:[{count:likes}], community_reports:[{count:0}] });
      state.communityPosts = [
        mkRow('1', 'team', 'Time <script>alert(1)</script> forte', 2, '2026-01-01T00:00:00Z', { team:[a.id, b.id, null, null, null, null] }, '<img src=x onerror=alert(2)>'),
        mkRow('2', 'tierlist', 'Minha tier', 9, '2026-01-02T00:00:00Z', { tiers:[{ label:'S', color:'#112233', items:[a.id] }] }),
        mkRow('3', 'team', 'Outro time', 5, '2026-01-03T00:00:00Z', { team:[b.id, null, null, null, null, null] }),
        { id:'x', kind:'team', title:'lixo', data:{ team: 'nao-e-lista' } },
      ].map(communityPostFromRow).filter(Boolean);
      state.communityLoaded = true;
      state.communityFilter = 'all'; state.communitySort = 'recent'; state.communitySearch = '';
      const html = renderComunidadeTab();
      const ordemRecente = communityVisiblePosts().map(p => p.id).join(',');
      state.communitySort = 'likes';
      const ordemLikes = communityVisiblePosts().map(p => p.id).join(',');
      state.communitySort = 'recent'; state.communityFilter = 'team';
      const soTimes = communityVisiblePosts().map(p => p.id).join(',');
      state.communityFilter = 'all'; state.communitySearch = b.name.toLowerCase();
      const porNome = communityVisiblePosts().map(p => p.id).sort().join(',');
      state.communitySearch = 'zzzz-nada';
      const nada = renderCommunityList();
      state.communitySearch = ''; state.communityPosts = bk[0]; state.communityLoaded = bk[1];
      supabaseAvailable = false; window.__sb = undefined;
      return { semBanco, html, ordemRecente, ordemLikes, soTimes, porNome, nada, total: 3 };
    })()`);
    assert.ok(r.semBanco.includes('precisa da conta online'));
    assert.ok(!r.html.includes('<script>alert(1)</script>') && r.html.includes('&lt;script&gt;'), 'título com HTML sai escapado');
    assert.ok(!r.html.includes('<img src=x onerror=alert(2)>'), 'nome do autor com HTML sai escapado');
    assert.ok(!r.html.includes('lixo'), 'post com dados inválidos nem aparece');
    assert.strictEqual(r.ordemRecente, '3,2,1');
    assert.strictEqual(r.ordemLikes, '2,3,1');
    assert.strictEqual(r.soTimes, '3,1');
    assert.ok(r.porNome.includes('1') && r.porNome.includes('3') && !r.porNome.includes('2'), 'busca pelo nome de um guerreiro do time (' + r.porNome + ')');
    assert.ok(r.nada.includes('Nada encontrado'));
  });

  await test('publicar na Comunidade: exige login, título e conteúdo; manda a linha certa; respeita o intervalo entre posts', async () => {
    runIn(sandbox, `
      window.__inserts = [];
      window.__sb = { client: { from: (table) => ({
        insert: (row) => { window.__inserts.push({ table, row }); return Promise.resolve({ error: null }); },
        select: () => ({ order: () => ({ limit: () => Promise.resolve({ error: null, data: [] }) }), eq: () => Promise.resolve({ error: null, data: [] }) }),
      }) } };
      supabaseAvailable = true;
      localStorage.removeItem('kiai_community_last');
      window.__bk = [state.team, state.communityCompose, state.discordUser, state.myProfile, state.collection];
      state.collection = { [state.characters[0].id]: { owned: true, level: 8 }, [state.characters[1].id]: { owned: true, level: 2 } };
      state.myProfile = { nickname: 'Apelido', public: true };
      state.discordUser = null;
      state.communityCompose = { kind: 'team', title: 'Meu time', desc: '  descrição  ', team: [state.characters[0].id, state.characters[1].id] };
    `);
    runIn(sandbox, 'publishCommunityPost()');
    await new Promise(res => setTimeout(res, 20));
    const semLogin = evalIn(sandbox, 'window.__inserts.length');
    runIn(sandbox, "state.discordUser = { id: 'uid-1', username: 'Fulano' }; state.communityCompose.title = 'ab'; publishCommunityPost();");
    await new Promise(res => setTimeout(res, 20));
    const tituloCurto = evalIn(sandbox, 'window.__inserts.length');
    runIn(sandbox, "state.communityCompose.title = 'Meu time'; publishCommunityPost();");
    await new Promise(res => setTimeout(res, 40));
    const row = evalIn(sandbox, 'window.__inserts[0] && window.__inserts[0].row');
    const table = evalIn(sandbox, 'window.__inserts[0] && window.__inserts[0].table');
    runIn(sandbox, "state.communityCompose = { kind: 'team', title: 'Segundo post', desc: '', team: [state.characters[0].id, state.characters[1].id] }; publishCommunityPost();");
    await new Promise(res => setTimeout(res, 40));
    const depoisDoSegundo = evalIn(sandbox, 'window.__inserts.length');
    runIn(sandbox, `
      state.team = window.__bk[0]; state.communityCompose = window.__bk[1]; state.discordUser = window.__bk[2]; state.myProfile = window.__bk[3]; state.collection = window.__bk[4];
      supabaseAvailable = false; window.__sb = undefined; window.__inserts = undefined; window.__bk = undefined;
      localStorage.removeItem('kiai_community_last');
    `);
    assert.strictEqual(semLogin, 0, 'sem login não publica');
    assert.strictEqual(tituloCurto, 0, 'título curto não publica');
    assert.strictEqual(table, 'community_posts');
    assert.strictEqual(row.user_id, 'uid-1');
    assert.strictEqual(row.kind, 'team');
    assert.strictEqual(row.title, 'Meu time');
    assert.strictEqual(row.description, 'descrição', 'descrição sai sem espaços sobrando');
    assert.strictEqual(row.author_name, 'Apelido', 'perfil público: usa o apelido');
    assert.ok(row.data.team.filter(Boolean).length === 2);
    assert.deepStrictEqual(Object.values(row.data.levels).sort(), [2, 8], 'o time publicado leva o nível de estrela de cada guerreiro (da Coleção)');
    assert.strictEqual(depoisDoSegundo, 1, 'o segundo post logo em seguida é barrado pelo intervalo');
  });

  await test('limite de times na Comunidade: 2 pra todos, 5 pra quem apoiou com R$ 10+ (soma só apoio ativo vinculado ao login); tier list não entra nessa conta', async () => {
    runIn(sandbox, `
      window.__ins = [];
      window.__sb = { client: { from: () => ({ insert: (row) => { window.__ins.push(row); return Promise.resolve({ error: null }); },
        select: () => ({ order: () => ({ limit: () => Promise.resolve({ error: null, data: [] }) }), eq: () => Promise.resolve({ error: null, data: [] }) }) }) } };
      supabaseAvailable = true;
      window.__bk3 = [state.team, state.communityPosts, state.communityCompose, state.discordUser, state.donors, state.myProfile, state.tierList, state.collection];
      state.myProfile = null;
      state.collection = { [state.characters[0].id]: { owned: true, level: 1 }, [state.characters[1].id]: { owned: true, level: 1 } };
      state.discordUser = { id: 'uid-L', username: 'Lim' };
      const mk = (id, kind) => ({ id, userId: 'uid-L', kind, title: 'T', desc: '', author: 'A', createdAt: '', data: {}, likes: 0, reports: 0 });
      state.communityPosts = [mk('a', 'team'), mk('b', 'team'), mk('c', 'tierlist')];
      state.donors = [];
    `);
    const sem = evalIn(sandbox, '[communityTeamLimit(), communityMyTeamCount()]');
    runIn(sandbox, "localStorage.removeItem('kiai_community_last'); state.communityCompose = { kind: 'team', title: 'Terceiro time', desc: '', team: [state.characters[0].id, state.characters[1].id] }; publishCommunityPost();");
    await new Promise(res => setTimeout(res, 30));
    const bloqueado = evalIn(sandbox, 'window.__ins.length');
    runIn(sandbox, "state.donors = [{ id: 'd1', number: 1, name: 'Lim', amount: 9.99, honras: [], active: true, linkedUserId: 'uid-L' }];");
    const quaseDez = evalIn(sandbox, 'communityTeamLimit()');
    runIn(sandbox, "state.donors = [{ id: 'd1', number: 1, name: 'Lim', amount: 10, honras: [], active: false, linkedUserId: 'uid-L' }];");
    const inativo = evalIn(sandbox, 'communityTeamLimit()');
    runIn(sandbox, "state.donors = [{ id: 'd1', number: 1, name: 'Lim', amount: 6, honras: [], active: true, linkedUserId: 'uid-L' }, { id: 'd2', number: 2, name: 'Lim', amount: 4, honras: [], active: true, linkedUserId: 'uid-L' }, { id: 'd3', number: 3, name: 'Outro', amount: 500, honras: [], active: true, linkedUserId: 'outro' }];");
    const somado = evalIn(sandbox, 'communityTeamLimit()');
    runIn(sandbox, "localStorage.removeItem('kiai_community_last'); state.communityCompose = { kind: 'team', title: 'Terceiro time', desc: '', team: [state.characters[0].id, state.characters[1].id] }; publishCommunityPost();");
    await new Promise(res => setTimeout(res, 40));
    const apoiadorPublica = evalIn(sandbox, 'window.__ins.length');
    runIn(sandbox, "state.donors = []; localStorage.removeItem('kiai_community_last'); state.communityCompose = { kind: 'tierlist', title: 'Minha tier', desc: '' }; state.tierList = { tiers: [{ id:'t1', label:'S', color:'#d65a44', items: [state.characters[0].id, state.characters[1].id, state.characters[2].id] }], unranked: [] }; publishCommunityPost();");
    await new Promise(res => setTimeout(res, 40));
    const tierLivre = evalIn(sandbox, 'window.__ins.length');
    const composeHtml = evalIn(sandbox, "(() => { const mk = (id) => ({ id, userId: 'uid-L', kind: 'team', title: 'T', desc: '', author: 'A', createdAt: '', data: {}, likes: 0, reports: 0 }); state.communityPosts = [mk('a'), mk('b')]; state.donors = []; state.communityCompose = { kind: 'team', title: '', desc: '', team: [] }; const h = renderCommunityCompose(); state.communityCompose = null; return h; })()");
    runIn(sandbox, `
      state.team = window.__bk3[0]; state.communityPosts = window.__bk3[1]; state.communityCompose = window.__bk3[2]; state.discordUser = window.__bk3[3]; state.donors = window.__bk3[4]; state.myProfile = window.__bk3[5]; state.tierList = window.__bk3[6]; state.collection = window.__bk3[7];
      supabaseAvailable = false; window.__sb = undefined; window.__ins = undefined; window.__bk3 = undefined;
      localStorage.removeItem('kiai_community_last');
    `);
    assert.deepStrictEqual(sem, [2, 2], 'sem apoio: limite 2 (tier list não conta nos times)');
    assert.strictEqual(bloqueado, 0, 'com 2 times já publicados, o terceiro é barrado');
    assert.strictEqual(quaseDez, 2, 'R$ 9,99 ainda não libera');
    assert.strictEqual(inativo, 2, 'apoio inativo (removido do mural) não conta');
    assert.strictEqual(somado, 5, 'R$ 6 + R$ 4 do mesmo login somam 10 e liberam 5; apoio de outra pessoa não conta');
    assert.strictEqual(apoiadorPublica, 1, 'apoiador com 2 times publica o terceiro');
    assert.strictEqual(tierLivre, 2, 'tier list continua livre mesmo com o limite de times cheio');
    assert.ok(composeHtml.includes('2/2') && composeHtml.includes('disabled'), 'formulário mostra 2/2 e trava o botão');
  });

  await test('sanitize do time: nível de estrela só de 1 a 15 e só de quem está no time; douradas 1-5, azuis 6-10, LR 11-15', () => {
    const r = evalIn(sandbox, `(() => {
      const d = sanitizeCommunityData('team', { team: ['c_a', 'c_b'], levels: { c_a: 7, c_b: 16, c_z: 4, 'x': 3 } });
      const d2 = sanitizeCommunityData('team', { team: ['c_a'], levels: { c_a: '<b>' } });
      const d3 = sanitizeCommunityData('team', { team: ['c_a'] });
      return { d, d2, d3, ouro: communityStarsHtml(3), azul: communityStarsHtml(8), nada: communityStarsHtml(0), lixo: communityStarsHtml('abc') };
    })()`);
    assert.deepStrictEqual(r.d.levels, { c_a: 7 }, 'nível 16, de quem não está no time ou inválido é descartado');
    assert.deepStrictEqual(r.d2.levels, {}, 'nível que não é número é descartado');
    assert.deepStrictEqual(r.d3.levels, {}, 'post antigo, sem níveis, continua válido');
    assert.ok(r.ouro.includes('gold') && r.ouro.includes('★★★☆☆'));
    assert.ok(r.azul.includes('blue') && r.azul.includes('★★★☆☆'), 'nível 8 = 3 estrelas azuis');
    assert.strictEqual(r.nada, '');
    assert.strictEqual(r.lixo, '');
  });

  await test('formulário do time: escolhe só guerreiros adquiridos da Coleção, até 6, e mostra as estrelas de cada um', () => {
    const r = evalIn(sandbox, `(() => {
      supabaseAvailable = true; window.__sb = { client: {} };
      const bk = [state.collection, state.communityCompose, state.discordUser, state.communityPosts, state.donors];
      const [a, b, c] = state.characters;
      state.discordUser = { id: 'u-form', username: 'Forma' }; state.communityPosts = []; state.donors = [];
      state.collection = {};
      const semColecao = renderCommunityTeamPart({ kind: 'team', title: '', desc: '', team: [], search: '' });
      state.collection = { [a.id]: { owned: true, level: 9 }, [b.id]: { owned: true, level: 2 } };
      state.communityCompose = { kind: 'team', title: '', desc: '', team: [a.id], search: '' };
      const html = renderCommunityCompose();
      const grid = renderCommunityPickerGrid({ team: [a.id], search: '' });
      const busca = renderCommunityPickerGrid({ team: [], search: b.name.toLowerCase() });
      const semResultado = renderCommunityPickerGrid({ team: [], search: 'zzzz-nao-existe' });
      state.collection = bk[0]; state.communityCompose = bk[1]; state.discordUser = bk[2]; state.communityPosts = bk[3]; state.donors = bk[4];
      supabaseAvailable = false; window.__sb = undefined;
      return { semColecao, html, grid, busca, semResultado, aNome: a.name, bNome: b.name, cNome: c.name };
    })()`);
    assert.ok(r.semColecao.includes('data-com-gocoll'), 'sem nada na Coleção, manda marcar guerreiros lá');
    assert.ok(r.html.includes('Seu time (1/6)') && r.html.includes('Meu time (da Coleção)'));
    assert.ok(r.grid.includes(r.aNome.replace(/&/g, '&amp;')) && r.grid.includes('data-com-pick'), 'lista os adquiridos');
    assert.ok(!r.grid.includes('>' + r.cNome + '<'), 'quem não está na Coleção não aparece pra escolher');
    assert.ok(r.grid.includes('blue'), 'nível 9 aparece com estrelas azuis');
    assert.ok(r.grid.includes('kz-com-pick on'), 'quem já está no time fica marcado');
    assert.ok(!r.busca.includes('>' + r.aNome + '<') || r.aNome === r.bNome, 'a busca filtra a lista');
    assert.ok(r.semResultado.includes('Nenhum guerreiro seu'));
  });

  await test('formulário do time: cada guerreiro vai pra casa escolhida (ou a primeira livre), troca de lugar e trava nas 6 casas — mesma lógica do Montador', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.communityCompose, state.collection];
      const ids = state.characters.slice(0, 8).map(c => c.id);
      state.collection = Object.fromEntries(ids.map(id => [id, { owned: true, level: 1 }]));
      const novo = () => { state.communityCompose = { kind: 'team', title: '', desc: '', team: [], search: '', slotSel: null }; return state.communityCompose; };
      let c = novo();
      placeComposePick(ids[0]); placeComposePick(ids[1]);
      const ordem = [...c.team];                                   // primeira casa livre, na ordem de escolha
      c.slotSel = 4; placeComposePick(ids[2]);                     // casa escolhida: casa 5
      const naCasa5 = c.team[4];
      c.slotSel = 0; placeComposePick(ids[2]);                     // quem já estava na casa 5 vai pra casa 1 (troca)
      const trocou = [c.team[0], c.team[4]];
      swapComposeSlots(0, 1);
      const swap = [c.team[0], c.team[1]];
      placeComposePick(ids[1]);                                    // sem casa escolhida, clicar em quem já está tira
      const tirou = c.team[0];
      c = novo();
      ids.forEach(id => placeComposePick(id));                     // 8 tentativas, só cabem 6
      const cheio = c.team.filter(Boolean).length;
      state.communityCompose = bk[0]; state.collection = bk[1];
      return { ordem, naCasa5, trocou, swap, tirou, cheio, ids };
    })()`);
    const ids = r.ids;
    assert.deepStrictEqual(r.ordem.slice(0, 3), [ids[0], ids[1], null], 'sem casa escolhida vai pra primeira livre');
    assert.strictEqual(r.naCasa5, ids[2], 'com a casa 5 escolhida, o guerreiro vai pra casa 5');
    assert.deepStrictEqual(r.trocou, [ids[2], ids[0]], 'escolher a casa 1 e clicar em quem está na casa 5 troca os dois');
    assert.deepStrictEqual(r.swap, [ids[1], ids[2]], 'trocar duas casas inverte os dois');
    assert.strictEqual(r.tirou, null, 'clicar de novo em quem já está tira do time');
    assert.strictEqual(r.cheio, 6, 'no máximo 6 casas');
  });

  await test('time publicado mantém a ordem das casas (posições vazias incluídas) e o card usa o mesmo layout do Montador', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.collection];
      const [a, b, c] = state.characters;
      state.collection = { [a.id]: { owned: true, level: 9 }, [b.id]: { owned: true, level: 2 }, [c.id]: { owned: true, level: 5 } };
      const data = communityShareData('team', { team: [null, c.id, null, a.id, b.id, null] });
      const html = renderCommunityTeamBody({ data });
      state.collection = bk[0];
      return { team: data.team, levels: data.levels, html, ids: [a.id, b.id, c.id], nomes: [a.name, b.name, c.name] };
    })()`);
    assert.deepStrictEqual(r.team, [null, r.ids[2], null, r.ids[0], r.ids[1], null], 'cada guerreiro fica na casa em que foi colocado');
    assert.strictEqual(Object.keys(r.levels).length, 3);
    assert.ok(r.html.includes('kz-slots') && r.html.includes('kz-slot') && r.html.includes('Casa 4') && r.html.includes('Casa 6'), 'mesmo grid de casas do Montador');
    assert.ok(r.html.includes('Persegue') && r.html.includes('Causa'), 'mostra Persegue/Causa de cada guerreiro');
    assert.ok(r.html.includes('kz-comp') && r.html.includes('combos'), 'mostra composição e contagem de combos como no Montador');
    assert.ok(!r.html.includes('kz-slot-remove'), 'no post publicado não tem botão de remover');
    assert.ok(r.html.indexOf('Casa 4') < r.html.indexOf('Casa 1'), 'mesma ordem visual do Montador: coluna 4-5-6 antes da 1-2-3');
  });

  await test('lista da Comunidade: cards limpos (sem botões de ação), com autor clicável e escapando HTML; abrir o post mostra o time completo e as ações', () => {
    const r = evalIn(sandbox, `(() => {
      supabaseAvailable = true; window.__sb = { client: {} };
      const bk = [state.communityPosts, state.communityLoaded, state.communityOpenPost, state.donors, state.discordUser];
      const [a, b] = state.characters;
      state.discordUser = null; state.donors = [];
      state.communityPosts = [
        { id: 'p1', userId: 'u-1', kind: 'team', title: 'Time <b>forte</b>', desc: 'desc do time', author: '<img src=x onerror=alert(1)>', createdAt: new Date().toISOString(), likes: 4, reports: 0,
          data: { team: [a.id, null, b.id, null, null, null], levels: { [a.id]: 9 } } },
        { id: 'p2', userId: 'u-2', kind: 'tierlist', title: 'Tier boa', desc: '', author: 'Beto', createdAt: new Date().toISOString(), likes: 1, reports: 0,
          data: { tiers: [{ label: 'S', color: '#112233', items: [a.id, b.id] }, { label: 'A', color: '#445566', items: [a.id] }] } },
      ];
      state.communityLoaded = true; state.communityOpenPost = null;
      const lista = renderComunidadeTab();
      const card = renderCommunityCard(state.communityPosts[0]);
      const cardTier = renderCommunityCard(state.communityPosts[1]);
      state.communityOpenPost = 'p1';
      const detalhe = renderComunidadeTab();
      state.communityOpenPost = 'nao-existe';
      const inexistente = renderComunidadeTab();
      state.communityPosts = bk[0]; state.communityLoaded = bk[1]; state.communityOpenPost = bk[2]; state.donors = bk[3]; state.discordUser = bk[4];
      supabaseAvailable = false; window.__sb = undefined;
      return { lista, card, cardTier, detalhe, inexistente };
    })()`);
    assert.ok(r.lista.includes('data-com-open="p1"') && r.lista.includes('data-com-open="p2"'), 'cada card abre o seu post');
    assert.ok(!r.lista.includes('data-com-like') && !r.lista.includes('data-com-load') && !r.lista.includes('data-com-report') && !r.lista.includes('kz-slots'), 'a lista não tem botões nem o time completo — só a prévia');
    assert.ok(!r.lista.includes('<img src=x onerror=alert(1)>') && !r.card.includes('<b>forte</b>'), 'título e autor com HTML saem escapados');
    assert.ok(r.card.includes('data-com-profile="u-1"'), 'nome do autor abre o perfil');
    assert.ok(r.cardTier.includes('kz-com-pv-chip'), 'tier list mostra os ranks na prévia');
    assert.ok(r.detalhe.includes('comBackBtn') && r.detalhe.includes('kz-slots') && r.detalhe.includes('data-com-like="p1"') && r.detalhe.includes('data-com-load="p1"'), 'post aberto: voltar, time completo e ações');
    assert.ok(!r.detalhe.includes('comSearch'), 'o post aberto não mostra a barra de busca da lista');
    assert.ok(r.inexistente.includes('comSearch'), 'post que não existe volta pra lista');
  });

  await test('perfil do autor: nome, patente, honras, estatísticas e publicações; dados só quando o perfil é público; tudo escapado', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.communityPosts, state.profiles, state.donors, state.discordUser];
      const mk = (id, kind, title, likes, when) => ({ id, userId: 'u-9', kind, title, desc: '', author: 'Nick Post', createdAt: when, likes, reports: 0, data: {} });
      state.communityPosts = [mk('a', 'team', 'Primeiro', 3, '2026-01-01T00:00:00Z'), mk('b', 'tierlist', 'Segundo <i>x</i>', 2, '2026-02-01T00:00:00Z'), mk('c', 'team', 'Terceiro', 5, '2026-03-01T00:00:00Z'), { id: 'z', userId: 'outro', kind: 'team', title: 'De outro', desc: '', author: 'O', createdAt: '2026-03-02T00:00:00Z', likes: 99, reports: 0, data: {} }];
      state.discordUser = { id: 'u-9', username: 'Eu' };
      state.donors = [{ id: 'd1', number: 1, name: 'Apoiador', amount: 120, honras: ['escriba'], active: true, linkedUserId: 'u-9' }];
      state.profiles = [{ id: 'u-9', public: true, nickname: 'Apelido <b>Público</b>', servidor: 'S12', bio: 'Bio do jogador', instagram: '@insta', twitch: '', youtube: '', showSocials: true, patenteForma: '', patenteCor: '' }];
      const publico = communityProfileModalHtml('u-9');
      state.profiles = [{ id: 'u-9', public: false, nickname: 'Segredo', servidor: 'S99', bio: 'Bio secreta', showSocials: true, instagram: '@oculto' }];
      state.donors = []; state.discordUser = null;
      const privado = communityProfileModalHtml('u-9');
      state.communityPosts = bk[0]; state.profiles = bk[1]; state.donors = bk[2]; state.discordUser = bk[3];
      return { publico, privado };
    })()`);
    assert.ok(r.publico.includes('S12') && r.publico.includes('Bio do jogador') && r.publico.includes('@insta'), 'perfil público mostra servidor, bio e redes');
    assert.ok(!r.publico.includes('<b>Público</b>') && r.publico.includes('&lt;b&gt;'), 'apelido com HTML sai escapado');
    assert.ok(r.publico.includes('Super Saiyajin God') && r.publico.includes('Escriba'), 'mostra a patente e as honras');
    assert.ok(r.publico.includes('<b>2</b> time') && r.publico.includes('<b>1</b> tier list') && r.publico.includes('<b>10</b> curtida'), 'estatísticas só dos posts dessa pessoa');
    assert.ok(r.publico.indexOf('Terceiro') < r.publico.indexOf('Primeiro'), 'publicações da mais nova pra mais antiga');
    assert.ok(!r.publico.includes('De outro'), 'não mistura posts de outras pessoas');
    assert.ok(r.publico.includes('Esse é você') && r.publico.includes('comEditProfileBtn'), 'no próprio perfil aparece "Esse é você" e o atalho de editar');
    assert.ok(!r.privado.includes('S99') && !r.privado.includes('Bio secreta') && !r.privado.includes('@oculto') && !r.privado.includes('Segredo'), 'perfil não público: nada do que a pessoa preencheu aparece');
    assert.ok(r.privado.includes('ainda não tornou o perfil público') && r.privado.includes('Nick Post'), 'usa só o nome dos posts e avisa que o perfil não é público');
    assert.ok(!r.privado.includes('comEditProfileBtn'), 'sem login igual ao autor, sem atalho de editar');
  });

  await test('post de time sem níveis (publicado na versão antiga) avisa só o autor; com níveis mostra estrelas e "Nv"', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = [state.discordUser, state.communityPosts];
      const [a, b] = state.characters;
      const mk = (levels) => ({ id: 'pz', userId: 'u-autor', kind: 'team', title: 'T', desc: '', author: 'A', createdAt: '', likes: 0, reports: 0, data: { team: [a.id, b.id, null, null, null, null], levels } });
      state.discordUser = { id: 'u-autor', username: 'A' };
      const antigoAutor = renderCommunityDetail(mk({}));
      state.discordUser = { id: 'outro', username: 'B' };
      const antigoOutro = renderCommunityDetail(mk({}));
      const novo = renderCommunityDetail(mk({ [a.id]: 7, [b.id]: 3 }));
      state.discordUser = bk[0]; state.communityPosts = bk[1];
      return { antigoAutor, antigoOutro, novo };
    })()`);
    assert.ok(r.antigoAutor.includes('sem os níveis de estrela'), 'o autor é avisado pra republicar');
    assert.ok(!r.antigoOutro.includes('sem os níveis de estrela'), 'quem vê de fora não vê o aviso');
    assert.ok(r.novo.includes('Nv 7') && r.novo.includes('Nv 3') && r.novo.includes('blue') && r.novo.includes('gold'), 'níveis aparecem com estrelas e "Nv"');
    assert.ok(!r.novo.includes('sem os níveis de estrela'));
  });

  await test('curtir: atualiza na hora, grava no banco, desfaz se o banco recusar e exige login', async () => {
    runIn(sandbox, `
      window.__likeCalls = []; window.__failLikes = false;
      window.__sb = { client: { from: (table) => ({
        insert: (row) => { window.__likeCalls.push(['insert', table, row]); return Promise.resolve({ error: window.__failLikes ? { message: 'boom' } : null }); },
        delete: () => ({ eq: () => ({ eq: () => { window.__likeCalls.push(['delete', table]); return Promise.resolve({ error: null }); } }) }),
      }) } };
      supabaseAvailable = true;
      window.__bk2 = [state.communityPosts, state.communityMyLikes, state.discordUser];
      state.communityPosts = [{ id: 'p1', userId: 'u2', kind: 'team', title: 'T', desc: '', author: 'A', createdAt: '', data: { team: [null,null,null,null,null,null] }, likes: 3, reports: 0 }];
      state.communityMyLikes = [];
      state.discordUser = null;
    `);
    runIn(sandbox, "toggleCommunityLike('p1')");
    await new Promise(res => setTimeout(res, 20));
    const semLogin = evalIn(sandbox, 'state.communityPosts[0].likes');
    runIn(sandbox, "state.discordUser = { id: 'uid-9', username: 'X' }; toggleCommunityLike('p1')");
    const otimista = evalIn(sandbox, '[state.communityPosts[0].likes, state.communityMyLikes.length]');
    await new Promise(res => setTimeout(res, 20));
    runIn(sandbox, "toggleCommunityLike('p1')");
    await new Promise(res => setTimeout(res, 20));
    const descurtiu = evalIn(sandbox, '[state.communityPosts[0].likes, state.communityMyLikes.length]');
    runIn(sandbox, "window.__failLikes = true; toggleCommunityLike('p1')");
    await new Promise(res => setTimeout(res, 30));
    const revertido = evalIn(sandbox, '[state.communityPosts[0].likes, state.communityMyLikes.length]');
    const calls = evalIn(sandbox, 'window.__likeCalls.map(c => c[0])');
    runIn(sandbox, `
      state.communityPosts = window.__bk2[0]; state.communityMyLikes = window.__bk2[1]; state.discordUser = window.__bk2[2];
      supabaseAvailable = false; window.__sb = undefined; window.__likeCalls = undefined; window.__bk2 = undefined; window.__failLikes = undefined;
    `);
    assert.strictEqual(semLogin, 3, 'sem login não curte');
    assert.deepStrictEqual(otimista, [4, 1], 'a curtida aparece na hora');
    assert.deepStrictEqual(descurtiu, [3, 0], 'curtir de novo tira a curtida');
    assert.deepStrictEqual(revertido, [3, 0], 'se o banco recusar, volta ao que era');
    assert.deepStrictEqual(calls, ['insert', 'delete', 'insert']);
  });

  await test('Comunidade aparece na navegação e é uma aba válida', () => {
    const r = evalIn(sandbox, "({ nav: NAV_TABS.includes('comunidade') })");
    assert.ok(r.nav);
  });

  console.log('\n[Segurança]');

  await test('CSP: o <meta> está em dia com o código (hash dos scripts) e não libera script inline nem eval', () => {
    const csp = require('./update-csp');
    const html = require('fs').readFileSync(require('path').join(__dirname, 'index.html'), 'utf8');
    const have = csp.currentPolicy(html);
    assert.ok(have, 'index.html precisa ter o <meta http-equiv="Content-Security-Policy">');
    assert.strictEqual(have, csp.buildPolicy(html), 'a CSP está desatualizada: rode "node update-csp.js" antes de publicar (senão o navegador bloqueia o site)');
    const script = (have.match(/script-src ([^;]*)/) || [])[1] || '';
    assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(script), 'script-src não pode liberar inline, eval nem curinga (' + script + ')');
    assert.ok(/'sha256-/.test(script), 'script-src precisa liberar os scripts do site por hash');
    assert.ok(/object-src 'none'/.test(have) && /base-uri 'self'/.test(have) && /form-action 'self'/.test(have));
    const connect = (have.match(/connect-src ([^;]*)/) || [])[1] || '';
    assert.ok(!/\*|https:\s|https:$/.test(connect), 'connect-src só pode ter o próprio site e o Supabase (' + connect + ')');
    assert.strictEqual(csp.inlineScripts(html).length, 2, 'esperava 2 scripts inline (chave da prévia do visual novo e Supabase); o código do site vem de js/ (liberado por self); se mudou, confira a CSP');
  });

  await test('não existe handler inline (onerror, onclick, onload…) no HTML — a CSP bloquearia', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, 'index.html'), 'utf8');
    const m = html.match(/\son(error|load|click|change|input|submit|mouse[a-z]+|focus|blur|key[a-z]+)\s*=/gi);
    assert.ok(!m, 'achei handler inline: ' + (m && m.join(', ')));
  });

  await test('Supabase e fontes vêm do próprio site (vendor/ e fonts/): nenhum CDN/Google no HTML nem na CSP, e a cópia do supabase-js não foi alterada', () => {
    const fs = require('fs'), path = require('path'), crypto = require('crypto');
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.ok(!/esm\.sh|fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|unpkg\.com|cdnjs/i.test(html.replace(/<!--[\s\S]*?-->/g, '')), 'o HTML não pode carregar nada de CDN/Google Fonts');
    assert.ok(/<script src="vendor\/supabase\.js"><\/script>/.test(html), 'o Supabase precisa vir de vendor/supabase.js');
    assert.ok(/<link rel="stylesheet" href="fonts\/fonts\.css">/.test(html), 'as fontes precisam vir de fonts/fonts.css');
    const csp = require('./update-csp').currentPolicy(html);
    assert.ok(!/esm\.sh|googleapis|gstatic/.test(csp), 'a CSP não pode liberar esm.sh nem Google Fonts');
    assert.ok(/font-src 'self'/.test(csp));
    const lib = fs.readFileSync(path.join(__dirname, 'vendor', 'supabase.js'));
    assert.strictEqual(crypto.createHash('sha256').update(lib).digest('hex'), 'd6a5c4414a5d4ce646d9c1de223aa7067d3ff664c15394ffeb7fcffc763354a3',
      'vendor/supabase.js mudou — se foi de propósito (atualização), troque o hash aqui e em vendor/LEIAME.txt');
    assert.ok(fs.existsSync(path.join(__dirname, 'vendor', 'LICENSE-supabase-js.txt')) && fs.existsSync(path.join(__dirname, 'fonts', 'LICENSES.txt')), 'licenças junto das cópias');
  });

  await test('fontes locais: todo kanji usado no site está coberto por alguma faixa baixada (senão cairia na fonte do sistema)', () => {
    const fs = require('fs'), path = require('path');
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, 'fonts', 'fonts.css'), 'utf8');
    const cjk = [...new Set([...html].filter(ch => /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/.test(ch)))].map(c => c.codePointAt(0));
    const inRange = (cp, ur) => ur.split(',').some(r => {
      r = r.trim().replace(/^U\+/i, '');
      if (r.includes('-')) { const [a, b] = r.split('-'); return cp >= parseInt(a, 16) && cp <= parseInt(b, 16); }
      return cp === parseInt(r, 16);
    });
    const ranges = [...css.matchAll(/font-family:'Shippori Mincho'[^}]*unicode-range:([^;]+);/g)].map(m => m[1]);
    // katakana (onomatopeias do visual novo, ex.: ワクワク) vêm da Dela Gothic One, não da Shippori
    const kanaRanges = [...css.matchAll(/font-family:'Dela Gothic One'[^}]*unicode-range:([^;]+);/g)].map(m => m[1]);
    const isKana = cp => cp >= 0x30A0 && cp <= 0x30FF;
    const faltando = cjk.filter(cp => !(isKana(cp) ? kanaRanges : ranges).some(r => inRange(cp, r))).map(cp => String.fromCodePoint(cp));
    assert.deepStrictEqual(faltando, [], 'kanji sem fonte local (rode "node fetch-fonts.js"): ' + faltando.join(' '));
    const arquivos = [...css.matchAll(/url\(([^)]+\.woff2)\)/g)].map(m => m[1]);
    arquivos.forEach(f => assert.ok(fs.existsSync(path.join(__dirname, 'fonts', f)), 'arquivo de fonte ausente: ' + f));
  });

  await test('Apagar meus dados: remove posts, curtidas, dados sincronizados e perfil do próprio login (e só eles); falha do banco não limpa nada na tela', async () => {
    runIn(sandbox, `
      window.__dels = []; window.__failDel = false;
      window.__sb = { client: { from: (table) => ({ delete: () => ({ eq: (col, val) => { window.__dels.push([table, col, val]); return Promise.resolve({ error: window.__failDel && table === 'user_data' ? { message: 'boom' } : null }); } }) }) } };
      supabaseAvailable = true;
      window.__bk5 = [state.discordUser, state.myProfile, state.communityPosts, state.communityMyLikes];
      state.discordUser = { id: 'uid-apagar', username: 'Fulano' };
      state.myProfile = { nickname: 'Nick', public: true };
      state.communityPosts = [{ id: 'a', userId: 'uid-apagar', kind: 'team', likes: 0, data: {} }, { id: 'b', userId: 'outro', kind: 'team', likes: 0, data: {} }];
      state.communityMyLikes = ['b'];
    `);
    runIn(sandbox, 'window.__r1 = null; deleteMyOnlineData().then(v => { window.__r1 = v; });');
    await new Promise(res => setTimeout(res, 30));
    const ok = { r: evalIn(sandbox, 'window.__r1'), dels: evalIn(sandbox, 'window.__dels.map(d => d.join(":"))'), posts: evalIn(sandbox, 'state.communityPosts.map(p => p.id)'), nick: evalIn(sandbox, 'state.myProfile.nickname'), likes: evalIn(sandbox, 'state.communityMyLikes.length') };
    runIn(sandbox, "window.__dels = []; window.__failDel = true; state.myProfile = { nickname: 'Nick', public: true }; window.__r2 = null; deleteMyOnlineData().then(v => { window.__r2 = v; });");
    await new Promise(res => setTimeout(res, 30));
    const falha = { r: evalIn(sandbox, 'window.__r2'), nick: evalIn(sandbox, 'state.myProfile.nickname'), dels: evalIn(sandbox, 'window.__dels.map(d => d[0])') };
    runIn(sandbox, `
      state.discordUser = window.__bk5[0]; state.myProfile = window.__bk5[1]; state.communityPosts = window.__bk5[2]; state.communityMyLikes = window.__bk5[3];
      supabaseAvailable = false; window.__sb = undefined; window.__dels = undefined; window.__failDel = undefined; window.__bk5 = undefined; window.__r1 = undefined; window.__r2 = undefined;
    `);
    assert.strictEqual(ok.r, true);
    assert.deepStrictEqual(ok.dels, ['community_posts:user_id:uid-apagar', 'community_likes:user_id:uid-apagar', 'user_data:user_id:uid-apagar', 'profiles:id:uid-apagar'], 'só apaga linhas do próprio login, nas 4 tabelas');
    assert.deepStrictEqual(ok.posts, ['b'], 'tira da tela só os posts da própria pessoa');
    assert.strictEqual(ok.nick, '', 'perfil volta em branco');
    assert.strictEqual(ok.likes, 0);
    assert.strictEqual(falha.r, false, 'se o banco recusar, avisa que falhou');
    assert.strictEqual(falha.nick, 'Nick', 'e não apaga o perfil da tela');
    assert.ok(!falha.dels.includes('profiles'), 'depois do erro, não segue apagando o resto');
  });

  await test('página de privacidade existe, não tem script, tem a própria CSP restrita e o site linka pra ela', () => {
    const fs = require('fs'), path = require('path');
    const pg = fs.readFileSync(path.join(__dirname, 'privacidade.html'), 'utf8');
    assert.ok(!/<script/i.test(pg), 'página de texto não precisa de script');
    assert.ok(/Content-Security-Policy" content="default-src 'none'/.test(pg));
    ['Supabase', 'Discord', 'Mercado Pago', 'GitHub Pages', 'Apagar meus dados'].forEach(w => assert.ok(pg.includes(w), 'a política precisa citar: ' + w));
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    assert.ok((html.match(/href="privacidade\.html"/g) || []).length >= 2, 'link no menu lateral e no Perfil');
  });

  console.log('\n[LR: estrelas coloridas (11 a 15)]');

  await test('fases das estrelas: dourada 1-5, azul 6-10, LR 11-15 (rótulos, estrelas de texto e Comunidade)', () => {
    const r = evalIn(sandbox, `(() => ({
      fases: [1, 5, 6, 10, 11, 15].map(starPhase), cheias: [1, 5, 6, 10, 11, 15].map(starFilled),
      rot: [3, 8, 11, 15].map(reqLabelText),
      rb: textStarsHtml(12).split('kz-rb').length - 1, rbAzul: textStarsHtml(8).split('kz-rb').length - 1,
      com12: communityStarsHtml(12), com15: communityStarsHtml(15), com16: communityStarsHtml(16), com8: communityStarsHtml(8),
      lim: [maxStarLevel(state.characters.find(c => c.name === 'Beerus')), maxStarLevel(state.characters.find(c => c.name === 'Android 17')), maxStarLevel(state.characters.find(c => c.name === 'Kuririn'))],
    }))()`);
    assert.deepStrictEqual(r.fases, ['gold', 'gold', 'blue', 'blue', 'lr', 'lr']);
    assert.deepStrictEqual(r.cheias, [1, 5, 1, 5, 1, 5]);
    assert.deepStrictEqual(r.rot, ['★3 Dourada', '★3 Azul', '★1 LR', '★5 LR']);
    assert.strictEqual(r.rb, 2, 'nível 12 = 2 estrelas coloridas');
    assert.strictEqual(r.rbAzul, 0);
    assert.ok(r.com12.includes('kz-com-stars lr') && r.com12.includes('Nv 12') && r.com12.includes('★★☆☆☆'));
    assert.ok(r.com15.includes('★★★★★') && r.com8.includes('blue') && r.com16 === '');
    assert.deepStrictEqual(r.lim, [15, 10, 10], 'só SSR chega ao LR (Beerus SSR; Android 17 SR e Kuririn R param no 10)');
    const lr = evalIn(sandbox, `(() => { const ssr = state.characters.filter(c => rarityLabel(c.rarity) === 'SSR'); return { com: ssr.filter(c => maxStarLevel(c) === 15).length, certo: ssr.every(c => (maxStarLevel(c) === 15) === temDadosLR(c)), tem: ssr.filter(temDadosLR).length }; })()`);
    assert.ok(lr.certo && lr.com === lr.tem && lr.com === 19, 'SSR sem dados de LR não chega ao 15 (só os 19 com habilidades de LR)');
  });

  await test('habilidades de LR: 19 guerreiros com 5 itens (★11 a ★15); entram no grupo "Super Despertar (LR)" e só liberam com o nível', () => {
    const r = evalIn(sandbox, `(() => {
      const comLR = Object.keys(ABILITY_PROGRESSION).filter(n => Array.isArray(ABILITY_PROGRESSION[n].lr));
      const itens = comLR.map(n => ABILITY_PROGRESSION[n].lr.map(x => x.estrelas).join(','));
      const vazios = comLR.filter(n => ABILITY_PROGRESSION[n].lr.some(x => !x.desc && !x.semTexto));
      const gLR = lv => { const u = getAbilityUnlocks('Beerus', lv); const g = u.groups.find(x => x.title === 'Super Despertar (LR)'); return g && g.tiers.map(x => x.unlocked); };
      const hit = getAbilityUnlocks('Hit', 15).groups.map(g => g.title);
      const semTexto = getAbilityUnlocks('Goku Instinto Superior', 15).groups.find(x => x.title === 'Super Despertar (LR)').tiers[0].data.desc;
      return { n: comLR.length, itens: [...new Set(itens)], vazios, l10: gLR(10), l12: gLR(12), l15: gLR(15), hit, semTexto, nomes: ABILITY_PROGRESSION['Beerus'].lr.map(x => x.nome), conta15: collUnlockCount(state.characters.find(c => c.name === 'Beerus'), 15), conta10: collUnlockCount(state.characters.find(c => c.name === 'Beerus'), 10) };
    })()`);
    assert.strictEqual(r.n, 19);
    assert.deepStrictEqual(r.itens, ['11,12,13,14,15']);
    assert.deepStrictEqual(r.vazios, [], 'todo item tem texto (ou está marcado como sem texto no APK)');
    assert.deepStrictEqual(r.l10, [false, false, false, false, false]);
    assert.deepStrictEqual(r.l12, [true, true, false, false, false]);
    assert.deepStrictEqual(r.l15, [true, true, true, true, true]);
    assert.ok(!r.hit.includes('Super Despertar (LR)'), 'guerreiro sem habilidades de LR não ganha o grupo');
    assert.ok(/ainda não disponível/.test(r.semTexto), 'item sem texto no APK avisa em vez de ficar vazio');
    assert.deepStrictEqual(r.nomes, ['Despertar Transcendente I', 'Redução de Dano', 'Despertar Supremo II', 'Aumento de Dano', 'Despertar Transcendente III']);
    assert.strictEqual(r.conta15 - r.conta10, 5, 'as 5 habilidades de LR contam como liberadas no nível 15');
  });

  await test('Coleção: botão Super Despertar só pros SSR no ★5 Azul; fase LR com estrelas coloridas e volta pro azul; nível limitado por raridade', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = state.collection;
      const ssr = state.characters.find(c => c.name === 'Beerus'), sr = state.characters.find(c => c.name === 'Android 17');
      const card = (c, lv) => { state.collection = { [c.id]: { owned: true, level: lv } }; return renderCollectionCard(c); };
      const out = {
        ssr5: card(ssr, 5), ssr10: card(ssr, 10), ssr12: card(ssr, 12), sr10: card(sr, 10), ssr7: card(ssr, 7),
      };
      state.collection = { [ssr.id]: { owned: true, level: 10 }, [sr.id]: { owned: true, level: 10 } };
      setCollectionLevel(ssr.id, 14); setCollectionLevel(sr.id, 14);
      const niveis = [state.collection[ssr.id].level, state.collection[sr.id].level];
      setCollectionLevel(ssr.id, 0);
      niveis.push(state.collection[ssr.id].level);
      state.collection = bk;
      return { ...out, niveis };
    })()`);
    assert.ok(r.ssr5.includes('data-awaken') && !r.ssr5.includes('data-lr-awaken'), 'no ★5 Dourada o botão é o Despertar normal');
    assert.ok(r.ssr10.includes('data-lr-awaken') && r.ssr10.includes('Nv.5 Azul'), 'SSR no ★5 Azul ganha o Super Despertar');
    assert.ok(!r.sr10.includes('data-lr-awaken'), 'SR não tem LR');
    assert.ok(r.ssr12.includes('Nv.2 LR') && r.ssr12.includes('kz-coll-card owned lr') && r.ssr12.includes('data-phase="lr"') && r.ssr12.includes('data-blueback') && !r.ssr12.includes('data-lr-awaken'), 'fase LR: rótulo, card colorido e botão pra voltar pro azul');
    assert.ok(r.ssr7.includes('data-goldback') && !r.ssr7.includes('data-blueback'));
    assert.deepStrictEqual(r.niveis, [14, 10, 1], 'SSR vai até 15, SR trava no 10 e o nível nunca cai abaixo de 1');
  });

  await test('safeHttpUrl: só http/https; javascript:, data: e afins viram vazio; sem esquema ganha https://', () => {
    const r = evalIn(sandbox, `(() => ({
      js: safeHttpUrl('javascript:alert(1)'), jsCaixa: safeHttpUrl('  JaVaScRiPt:alert(1)'), data: safeHttpUrl('data:text/html,<b>x</b>'), ftp: safeHttpUrl('ftp://a.com'),
      https: safeHttpUrl('https://x.com/user'), semEsquema: safeHttpUrl('x.com/user'), http: safeHttpUrl('http://a.com'), vazio: safeHttpUrl(''), nulo: safeHttpUrl(null),
      avatarHttp: safeHttpsUrl('http://a.com/x.png'), avatarHttps: safeHttpsUrl('https://cdn.discordapp.com/a.png'),
    }))()`);
    assert.strictEqual(r.js, ''); assert.strictEqual(r.jsCaixa, ''); assert.strictEqual(r.data, ''); assert.strictEqual(r.ftp, '');
    assert.strictEqual(r.https, 'https://x.com/user'); assert.strictEqual(r.semEsquema, 'https://x.com/user'); assert.strictEqual(r.http, 'http://a.com');
    assert.strictEqual(r.vazio, ''); assert.strictEqual(r.nulo, '');
    assert.strictEqual(r.avatarHttp, '', 'avatar só vale se for https'); assert.strictEqual(r.avatarHttps, 'https://cdn.discordapp.com/a.png');
  });

  await test('popup do apoiador: link com javascript: não vira <a href>; link normal continua clicável', () => {
    const r = evalIn(sandbox, `(() => {
      const mal = donorProfileModalHtml({ id: 'a', number: 1, name: 'Mal', amount: 5, honras: [], active: true, link: 'javascript:alert(document.cookie)' });
      const ok = donorProfileModalHtml({ id: 'b', number: 2, name: 'Ok', amount: 5, honras: [], active: true, link: 'https://x.com/ok' });
      return { mal, ok };
    })()`);
    assert.ok(!/href="javascript:/i.test(r.mal) && !/<a [^>]*javascript:/i.test(r.mal), 'link javascript: não pode virar href');
    assert.ok(r.mal.includes('javascript:alert'), 'o texto aparece (escapado), só não é clicável');
    assert.ok(r.ok.includes('href="https://x.com/ok"'));
  });

  await test('listas públicas vêm das vistas seguras (sem valor exato de doação e sem redes escondidas), com plano B enquanto a vista não existe; admin lê a tabela', async () => {
    runIn(sandbox, `
      window.__reads = [];
      const rows = { donations_public: [{ id: 'd1', number: 1, name: 'A', amount: 50, honras: [], active: true, user_id: 'u1' }], donations: [{ id: 'd1', number: 1, name: 'A', amount: 73.5, honras: [], active: true, user_id: 'u1' }], profiles_public: [{ id: 'u1', nickname: 'Pub', is_public: true, show_socials: false }], profiles: [{ id: 'u1', nickname: 'Pub', is_public: true, show_socials: false, instagram: '@oculto' }] };
      window.__missing = {};
      window.__sb = { client: { from: (table) => {
        const q = { select: () => q, order: () => q, eq: () => q,
          then: (res) => { window.__reads.push(table); res(window.__missing[table] ? { error: { message: 'nao existe' }, data: null } : { error: null, data: rows[table] || [] }); } };
        return q;
      } } };
      supabaseAvailable = true;
      window.__bk4 = [state.discordUser, state.donors, state.profiles, state.myDonationTotal];
      state.discordUser = null;
    `);
    runIn(sandbox, 'refreshDonorsRemote(); refreshProfilesRemote();');
    await new Promise(res => setTimeout(res, 30));
    const publico = { reads: evalIn(sandbox, 'window.__reads.slice()'), amount: evalIn(sandbox, 'state.donors[0].amount'), nick: evalIn(sandbox, 'state.profiles[0].nickname') };
    runIn(sandbox, "window.__reads = []; window.__missing = { donations_public: true, profiles_public: true }; refreshDonorsRemote(); refreshProfilesRemote();");
    await new Promise(res => setTimeout(res, 30));
    const planB = { reads: evalIn(sandbox, 'window.__reads.slice()'), amount: evalIn(sandbox, 'state.donors[0].amount') };
    runIn(sandbox, "window.__reads = []; window.__missing = {}; state.discordUser = { id: window.ADMIN_DISCORD_ID, username: 'Dono' }; refreshDonorsRemote();");
    await new Promise(res => setTimeout(res, 30));
    const admin = { reads: evalIn(sandbox, 'window.__reads.slice()'), amount: evalIn(sandbox, 'state.donors[0].amount'), total: evalIn(sandbox, 'state.myDonationTotal') };
    runIn(sandbox, `
      state.discordUser = window.__bk4[0]; state.donors = window.__bk4[1]; state.profiles = window.__bk4[2]; state.myDonationTotal = window.__bk4[3];
      supabaseAvailable = false; window.__sb = undefined; window.__reads = undefined; window.__missing = undefined; window.__bk4 = undefined;
    `);
    assert.ok(publico.reads.includes('donations_public') && !publico.reads.includes('donations'), 'visitante lê a vista de doações, não a tabela (' + publico.reads + ')');
    assert.ok(publico.reads.includes('profiles_public') && !publico.reads.includes('profiles'), 'visitante lê a vista de perfis, não a tabela');
    assert.strictEqual(publico.amount, 50, 'o valor que o visitante vê é só a faixa da patente');
    assert.strictEqual(planB.amount, 73.5, 'sem a vista, cai pra tabela (comportamento antigo)');
    assert.ok(admin.reads[0] === 'donations' && !admin.reads.includes('donations_public'), 'admin lê a tabela com o valor exato');
    assert.strictEqual(admin.amount, 73.5);
    assert.strictEqual(admin.total, 73.5, 'o total real do próprio login vem da tabela (valor exato)');
  });

  console.log('\n[ids estáveis do elenco padrão]');

  await test('ids do elenco padrão são únicos e iguais entre duas cargas da página (equipe/coleção/favoritos sobrevivem ao recarregar)', async () => {
    const ids1 = evalIn(sandbox, "state.characters.map(c => c.id)");
    const sandbox2 = await loadApp();
    const ids2 = evalIn(sandbox2, "state.characters.map(c => c.id)");
    assert.strictEqual(new Set(ids1).size, ids1.length, 'tem id repetido no elenco');
    assert.deepStrictEqual(ids2, ids1, 'os ids mudaram de uma carga pra outra');
  });

  console.log('\n[sincronização de dados pessoais via Discord/Supabase]');

  await test('applyStoredValue aplica cada chave certinho em cima do state ao vivo', () => {
    const r = evalIn(sandbox, `(() => {
      const backup = JSON.parse(JSON.stringify({team:state.team, tab:state.tab, favs:state.favs}));
      applyStoredValue('team_state', JSON.stringify({team:['a','b',null,null,null,null]}));
      applyStoredValue('favs', JSON.stringify(['x','y']));
      applyStoredValue('ui_tab', 'guias');
      applyStoredValue('ui_tab', 'aba-que-nao-existe'); // chave inválida não deveria mudar nada
      const out = {team: state.team, favs: state.favs, tab: state.tab};
      state.team = backup.team; state.tab = backup.tab; state.favs = backup.favs;
      return out;
    })()`);
    assert.deepStrictEqual(r.team, ['a','b',null,null,null,null]);
    assert.deepStrictEqual(r.favs, ['x','y']);
    assert.strictEqual(r.tab, 'guias', 'aba inválida não deveria ter sido aplicada, deveria continuar na última válida (guias)');
  });

  await test('persist() sempre salva local mesmo sem Discord logado (sem tentar tocar no Supabase)', async () => {
    runIn(sandbox, "persist('favs', JSON.stringify(['p1','p2']))");
    await new Promise(r => setTimeout(r, 20));
    const saved = JSON.parse(evalIn(sandbox, "localStorage.getItem('kiai_favs')"));
    assert.deepStrictEqual(saved, ['p1','p2']);
    runIn(sandbox, "persist('favs', JSON.stringify([]))"); // limpa
  });

  await test('logado (Supabase simulado), persist() manda um upsert pra tabela user_data com o próprio user_id', async () => {
    runIn(sandbox, `
      window.__upsertCalls = [];
      window.__sb = { client: { from: (table) => ({ upsert: (row) => { window.__upsertCalls.push({table, row}); return Promise.resolve({error:null}); } }) } };
      supabaseAvailable = true;
      state.discordUser = { id: 'user-uid-123', username: 'Fulano' };
    `);
    runIn(sandbox, "persist('tier_list', JSON.stringify({tiers:[]}))");
    await new Promise(res => setTimeout(res, 20));
    const calls = evalIn(sandbox, 'window.__upsertCalls');
    runIn(sandbox, "supabaseAvailable = false; state.discordUser = null; window.__sb = undefined; window.__upsertCalls = undefined;");
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].table, 'user_data');
    assert.deepStrictEqual(calls[0].row, { user_id:'user-uid-123', key:'tier_list', value: JSON.stringify({tiers:[]}) });
  });

  await test('logado (Supabase simulado), pullUserDataFromRemote() aplica as linhas vindas do servidor e refaz o cache local', async () => {
    // usa um id de personagem de verdade — pullUserDataFromRemote() sanitiza favs contra
    // o elenco carregado, então um id inventado seria (corretamente) descartado no filtro.
    const realId = evalIn(sandbox, 'state.characters[0].id');
    runIn(sandbox, `
      window.__sb = { client: { from: () => ({
        select: () => ({ eq: () => Promise.resolve({ error:null, data: [
          { key:'favs', value: JSON.stringify([${JSON.stringify(realId)}]) },
          { key:'ui_tab', value: 'tierlist' },
        ] }) }),
      }) } };
      supabaseAvailable = true;
      state.discordUser = { id:'user-uid-456', username:'Ciclana' };
    `);
    runIn(sandbox, "pullUserDataFromRemote()");
    await new Promise(res => setTimeout(res, 30));
    const out = evalIn(sandbox, `(() => {
      const o = { favs: state.favs, tab: state.tab, localFavs: JSON.parse(localStorage.getItem('kiai_favs')) };
      return o;
    })()`);
    runIn(sandbox, "supabaseAvailable = false; state.discordUser = null; window.__sb = undefined; state.favs = []; state.tab = 'chars';");
    assert.deepStrictEqual(out.favs, [realId], 'favs deveria ter vindo do "servidor"');
    assert.strictEqual(out.tab, 'tierlist');
    assert.deepStrictEqual(out.localFavs, [realId], 'o valor puxado do servidor também deveria ficar salvo local (cache)');
  });

  await test('donors (Aliança Z) não passam por persist()/user_data — continuam num canal público separado', () => {
    // garante que a lista de chaves sincronizadas por conta pessoal não inclui dado público
    const keys = evalIn(sandbox, 'SYNCED_KEYS');
    assert.ok(!keys.includes('donors') && !keys.includes('next_donor_number'), 'donors é dado público, não deveria ir na mesma tabela privada por usuário');
  });

  console.log('\n[Perfil pessoal e link com apoiador na Aliança Z]');

  await test('renderPerfilTab() não estoura erro logado, deslogado ou sem Supabase configurado', () => {
    const r = evalIn(sandbox, `(() => {
      const semSupabase = renderPerfilTab();
      supabaseAvailable = true;
      window.__sb = { client: {} };
      const deslogado = renderPerfilTab();
      state.discordUser = { id:'u1', username:'Fulano' };
      state.myProfile = { nickname:'Fulaninho', servidor:'S12', bio:'Oi!', instagram:'', twitch:'', youtube:'', avatarCharId:'', showSocials:false, public:false };
      const logado = renderPerfilTab();
      state.discordUser = null; state.myProfile = null; supabaseAvailable = false; window.__sb = undefined;
      return { semSupabase, deslogado, logado };
    })()`);
    assert.ok(!r.semSupabase.includes('perfilNickInput'));
    assert.ok(!r.deslogado.includes('perfilNickInput'), 'sem login não deveria mostrar o formulário');
    assert.ok(r.logado.includes('perfilNickInput') && r.logado.includes('Fulaninho'));
  });

  await test('linkedProfileFor só usa o perfil linkado se a própria pessoa marcou "público"', () => {
    const r = evalIn(sandbox, `(() => {
      state.profiles = [
        { id:'dono-privado', nickname:'Escondido', public:false },
        { id:'dono-publico', nickname:'Visível', servidor:'S5', public:true },
      ];
      const semLink = linkedProfileFor({ linkedUserId:null });
      const linkadoPrivado = linkedProfileFor({ linkedUserId:'dono-privado' });
      const linkadoPublico = linkedProfileFor({ linkedUserId:'dono-publico' });
      const linkadoInexistente = linkedProfileFor({ linkedUserId:'nao-existe' });
      state.profiles = [];
      return {
        semLink, linkadoPrivado, linkadoInexistente,
        linkadoPublicoNick: linkadoPublico && linkadoPublico.nickname,
      };
    })()`);
    assert.strictEqual(r.semLink, null);
    assert.strictEqual(r.linkadoPrivado, null, 'perfil marcado como não-público nunca deveria aparecer, mesmo linkado');
    assert.strictEqual(r.linkadoInexistente, null);
    assert.strictEqual(r.linkadoPublicoNick, 'Visível');
  });

  await test('renderDonorCard e o popup usam o nick/servidor do perfil linkado (público) no lugar do que o admin digitou', () => {
    const r = evalIn(sandbox, `(() => {
      state.profiles = [{ id:'dono-publico', nickname:'Apelido Público', servidor:'S7', bio:'Minha bio', avatarCharId:'', showSocials:false, public:true }];
      const donor = { id:'d1', number:1, name:'Nome Digitado Pelo Admin', amount:30, quote:'Frase do admin', honras:[], active:true, linkedUserId:'dono-publico' };
      const card = renderDonorCard(donor, 0);
      const modal = donorProfileModalHtml(donor);
      state.profiles = [];
      return { card, modal };
    })()`);
    assert.ok(r.card.includes('Apelido Público') && !r.card.includes('Nome Digitado Pelo Admin'));
    assert.ok(r.card.includes('S7'));
    assert.ok(r.modal.includes('Apelido Público') && r.modal.includes('Minha bio'), 'bio do perfil deveria substituir a frase digitada pelo admin');
  });

  await test('logado (Supabase simulado), saveMyProfile() manda um upsert pra tabela profiles com o próprio id', async () => {
    runIn(sandbox, `
      window.__upsertCalls = [];
      window.__sb = { client: { from: (table) => ({
        upsert: (row) => { window.__upsertCalls.push({table, row}); return Promise.resolve({error:null}); },
        select: () => ({ eq: () => Promise.resolve({error:null, data:[]}) }),
      }) } };
      supabaseAvailable = true;
      state.discordUser = { id:'user-uid-789', username:'Fulano' };
      state.myProfile = { nickname:'Nick', servidor:'S1', bio:'Bio', instagram:'insta', twitch:'', youtube:'', avatarCharId:'char1', showSocials:true, public:true };
    `);
    runIn(sandbox, "saveMyProfile()");
    await new Promise(res => setTimeout(res, 20));
    const calls = evalIn(sandbox, 'window.__upsertCalls');
    runIn(sandbox, "supabaseAvailable = false; state.discordUser = null; state.myProfile = null; window.__sb = undefined; window.__upsertCalls = undefined;");
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].table, 'profiles');
    assert.deepStrictEqual(calls[0].row, {
      id:'user-uid-789', nickname:'Nick', servidor:'S1', bio:'Bio', instagram:'insta', twitch:null, youtube:null,
      avatar_char_id:'char1', show_socials:true, is_public:true, patente_forma:null, patente_cor:null,
    });
  });

  await test('saveMyProfile(): se o banco ainda não tem as colunas de forma/cor da patente, salva o resto do perfil mesmo assim', async () => {
    runIn(sandbox, `
      window.__upsertCalls = [];
      window.__sb = { client: { from: (table) => ({
        upsert: (row) => {
          window.__upsertCalls.push({table, row});
          return Promise.resolve('patente_forma' in row ? {error:{message:'column "patente_forma" does not exist'}} : {error:null});
        },
        select: () => ({ eq: () => Promise.resolve({error:null, data:[]}) }),
      }) } };
      supabaseAvailable = true;
      state.discordUser = { id:'user-uid-789', username:'Fulano' };
      state.myProfile = { nickname:'Nick', servidor:'S1', bio:'', instagram:'', twitch:'', youtube:'', avatarCharId:'', patenteForma:'Beast', patenteCor:'', showSocials:false, public:true };
    `);
    runIn(sandbox, "saveMyProfile()");
    await new Promise(res => setTimeout(res, 30));
    const calls = evalIn(sandbox, 'window.__upsertCalls');
    runIn(sandbox, "supabaseAvailable = false; state.discordUser = null; state.myProfile = null; window.__sb = undefined; window.__upsertCalls = undefined;");
    assert.strictEqual(calls.length, 2, 'tenta com as colunas novas e, se o banco recusar, repete sem elas');
    assert.ok('patente_forma' in calls[0].row && !('patente_forma' in calls[1].row));
    assert.strictEqual(calls[1].row.nickname, 'Nick');
  });

  await test('logado (Supabase simulado), refreshMyProfile() aplica a linha existente ou volta um rascunho em branco', async () => {
    runIn(sandbox, `
      window.__sb = { client: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ error:null, data: {
        nickname:'Servidor', servidor:'S9', bio:'', instagram:'', twitch:'', youtube:'', avatar_char_id:null, show_socials:false, is_public:false,
      } }) }) }) }) } };
      supabaseAvailable = true;
      state.discordUser = { id:'user-uid-000', username:'Ciclana' };
    `);
    runIn(sandbox, "refreshMyProfile()");
    await new Promise(res => setTimeout(res, 20));
    const comPerfil = evalIn(sandbox, 'state.myProfile');
    runIn(sandbox, `
      window.__sb = { client: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ error:null, data: null }) }) }) }) } };
    `);
    runIn(sandbox, "refreshMyProfile()");
    await new Promise(res => setTimeout(res, 20));
    const semPerfil = evalIn(sandbox, 'state.myProfile');
    runIn(sandbox, "supabaseAvailable = false; state.discordUser = null; state.myProfile = null; window.__sb = undefined;");
    assert.strictEqual(comPerfil.nickname, 'Servidor');
    assert.strictEqual(comPerfil.servidor, 'S9');
    assert.deepStrictEqual(semPerfil, { nickname:'', servidor:'', bio:'', instagram:'', twitch:'', youtube:'', avatarCharId:'', patenteForma:'', patenteCor:'', showSocials:false, public:false }, 'sem linha no servidor deveria voltar um rascunho em branco, não null/erro');
  });

  console.log('\n[layout Kizuna: lógica nova]');

  await test('filtro de raridade "SSR" inclui os SSR [Limitado] e exclui SR/R', () => {
    const r = evalIn(sandbox, `(() => {
      state.filters = {search:'', rarity:'SSR', type:null, affinity:null, element:null};
      const list = getFilteredChars().map(c => c.rarity);
      state.filters = {search:'', rarity:null, type:null, affinity:null, element:null};
      return list;
    })()`);
    assert.ok(r.length > 0);
    assert.ok(r.every(x => x.startsWith('SSR')), 'veio alguém que não é SSR');
    assert.ok(r.some(x => x.includes('Limitado')), 'SSR [Limitado] deveria entrar no filtro SSR');
  });

  await test('"Sugestão por raridade" põe Ultimate/Lendário/Limitado no 1º rank, SSR no 2º, SR no 3º, R no 4º', () => {
    const r = evalIn(sandbox, `(() => {
      const backup = JSON.stringify(state.tierList);
      suggestTierListByRarity();
      const byTier = state.tierList.tiers.map(t => t.items.map(id => getChar(id).rarity));
      const unranked = state.tierList.unranked.length;
      state.tierList = JSON.parse(backup);
      return {byTier, unranked};
    })()`);
    assert.strictEqual(r.unranked, 0);
    assert.ok(r.byTier[0].length && r.byTier[0].every(x => x.includes('Limitado') || x.includes('Lendário') || x.includes('Ultimate')));
    assert.ok(r.byTier[1].length && r.byTier[1].every(x => x === 'SSR'));
    assert.ok(r.byTier[2].length && r.byTier[2].every(x => x === 'SR'));
    assert.ok(r.byTier[3].length && r.byTier[3].every(x => x === 'R'));
  });

  await test('placeChar: casa selecionada recebe o guerreiro e troca de lugar se ele já estava em campo', () => {
    const r = evalIn(sandbox, `(() => {
      const [a, b] = state.characters;
      state.team = [a.id, null, null, null, b.id, null];
      state.slotSel = 4;
      placeChar(a.id);
      const afterSwap = [...state.team];
      state.slotSel = null;
      placeChar(b.id);
      const afterRemove = [...state.team];
      state.team = Array(6).fill(null);
      return {afterSwap, afterRemove, a: a.id, b: b.id};
    })()`);
    assert.strictEqual(r.afterSwap[4], r.a, 'a casa 5 deveria receber o personagem escolhido');
    assert.strictEqual(r.afterSwap[0], r.b, 'quem estava na casa 5 deveria ir pra casa antiga do escolhido');
    assert.ok(!r.afterRemove.includes(r.b), 'sem casa selecionada, clicar em quem já está em campo tira ele');
  });

  await test('favoritar persiste no storage e excluir o personagem limpa equipe/favoritos/tier list', async () => {
    const id = evalIn(sandbox, "state.characters[5].id");
    runIn(sandbox, `toggleFav(${JSON.stringify(id)})`);
    await new Promise(r => setTimeout(r, 20));
    assert.ok(JSON.parse(evalIn(sandbox, "localStorage.getItem('kiai_favs')")).includes(id));
    // excluir é só do dono: simula o login de administrador durante a exclusão
    runIn(sandbox, `supabaseAvailable = true; window.__sb = { client: { from: () => ({ upsert: async () => ({}), select: () => ({ eq: async () => ({ data: [] }) }) }) } }; state.discordUser = { id: window.ADMIN_DISCORD_ID, username: 'Dono' };
      state.team[2] = ${JSON.stringify(id)}; deleteCharacter(${JSON.stringify(id)});
      state.discordUser = null; supabaseAvailable = false; window.__sb = undefined;`);
    const r = evalIn(sandbox, `({
      stillExists: state.characters.some(c => c.id === ${JSON.stringify(id)}),
      inTeam: state.team.includes(${JSON.stringify(id)}),
      inFavs: state.favs.includes(${JSON.stringify(id)}),
      inTiers: state.tierList.tiers.some(t => t.items.includes(${JSON.stringify(id)})) || state.tierList.unranked.includes(${JSON.stringify(id)}),
    })`);
    assert.deepStrictEqual(r, {stillExists:false, inTeam:false, inFavs:false, inTiers:false});
  });

  await test('Log de crash: envia para site_errors, sem repetir, no máximo 5 por visita; painel só para o dono', () => {
    const r = evalIn(sandbox, `(() => {
      const enviados = [];
      const antes = { sb: window.__sb, av: supabaseAvailable };
      crashEnviados = 0; crashVistos.clear(); crashFila = [];
      window.__sb = { client: { from: t => ({ insert: l => { enviados.push([t, l]); return Promise.resolve({}); } }) } };
      reportCrash('falhou A', 'pilha A', { aba: 'chars' });
      reportCrash('falhou A', 'pilha A');                // repetido: não envia
      for(let i = 0; i < 10; i++) reportCrash('falhou ' + i, null);
      const total = enviados.length, tabela = enviados[0][0], primeiro = enviados[0][1];
      const grande = (crashEnviados = 0, crashVistos.clear(), enviados.length = 0, reportCrash('x'.repeat(900), 'y'.repeat(5000)), enviados[0][1]);
      // painel: visitante logado não vê; dono vê
      supabaseAvailable = true; state.discordUser = { id: 'outro', username: 'Fulano' };
      state.myProfile = null;
      const outro = renderPerfilTab().includes('crashLoadBtn');
      state.discordUser = { id: window.ADMIN_DISCORD_ID, username: 'Dono' };
      const dono = renderPerfilTab().includes('crashLoadBtn');
      state.discordUser = null; supabaseAvailable = antes.av; window.__sb = antes.sb; crashEnviados = 0; crashVistos.clear(); crashFila = [];
      return { total, tabela, msg: primeiro.msg, aba: primeiro.extra.aba, temPilha: !!primeiro.stack, tamMsg: grande.msg.length, tamPilha: grande.stack.length, outro, dono };
    })()`);
    assert.strictEqual(r.tabela, 'site_errors');
    assert.strictEqual(r.total, 5, 'no máximo 5 por visita, sem repetir');
    assert.strictEqual(r.msg, 'falhou A');
    assert.strictEqual(r.aba, 'chars');
    assert.ok(r.temPilha);
    assert.strictEqual(r.tamMsg, 500, 'mensagem cortada no limite do banco');
    assert.strictEqual(r.tamPilha, 2000, 'pilha cortada no limite do banco');
    assert.strictEqual(r.outro, false, 'outra conta não vê o log');
    assert.strictEqual(r.dono, true, 'o dono vê o painel do log');
  });

  await test('Edição de guerreiros só do dono; cópia salva antiga não substitui a lista do site para visitantes', () => {
    const r = evalIn(sandbox, `(() => {
      const base = DEFAULT_CHARACTERS.length;
      const goku = siteCharacters().find(c => c.name === 'Goku');
      // visitante com uma cópia velha salva (Goku editado + um guerreiro inventado): é ignorada
      storedCharacters = [ Object.assign(JSON.parse(JSON.stringify(goku)), { type: 'Defesa', _editado: true }), { id: 'c_inventado', name: 'Inventado', tags: [], skill: {}, supreme: {}, combo: { triggers: [], effects: [] } } ];
      const visitante = siteCharacters();
      const v = { total: visitante.length, gokuTipo: visitante.find(c => c.name === 'Goku').type, inventado: visitante.some(c => c.id === 'c_inventado') };
      const id = goku.id;
      openCharEditor(id); const editorVisitante = !!state.editingChar; state.editingChar = null;
      const fichaVisitante = renderCharDetailPage(id).includes('edit-char');
      const listaVisitante = renderCharsTab().includes('id="addCharBtn"');
      // dono: as fichas que ele editou e as que criou ficam por cima
      supabaseAvailable = true; window.__sb = { client: {} }; state.discordUser = { id: window.ADMIN_DISCORD_ID, username: 'Dono' };
      const dono = siteCharacters();
      const d = { total: dono.length, gokuTipo: dono.find(c => c.name === 'Goku').type, inventado: dono.some(c => c.id === 'c_inventado') };
      const fichaDono = renderCharDetailPage(id).includes('edit-char');
      const listaDono = renderCharsTab().includes('id="addCharBtn"');
      state.discordUser = null; supabaseAvailable = false; window.__sb = undefined; storedCharacters = null;
      refreshCharacters();
      return { base, v, d, editorVisitante, fichaVisitante, listaVisitante, fichaDono, listaDono, gokuOriginal: goku.type };
    })()`);
    assert.strictEqual(r.v.total, r.base, 'visitante vê exatamente a lista do site');
    assert.strictEqual(r.v.gokuTipo, r.gokuOriginal, 'edição salva antiga não vale para visitante');
    assert.strictEqual(r.v.inventado, false);
    assert.strictEqual(r.editorVisitante, false, 'visitante não abre o editor');
    assert.strictEqual(r.fichaVisitante, false, 'visitante não vê "Editar dados de combo"');
    assert.strictEqual(r.listaVisitante, false, 'visitante não vê "Adicionar personagem"');
    assert.strictEqual(r.d.total, r.base + 1, 'dono vê o guerreiro que criou');
    assert.strictEqual(r.d.gokuTipo, 'Defesa', 'dono vê a ficha que editou');
    assert.ok(r.fichaDono && r.listaDono, 'dono vê os botões de edição');
  });

  await test('"Ajustar retrato" só aparece e funciona para o dono (Discord de administrador)', () => {
    const r = evalIn(sandbox, `(() => {
      const id = state.characters[0].id;
      const view = () => ({ ficha: renderCharDetailPage(id).includes('id="heroAdjustBtn"'), lista: renderCharsTab().includes('id="heroAdjustBtn"') });
      const semLogin = { admin: isHeroAdmin(), ...view() };
      startHeroEdit('detail', id); const editouSemLogin = !!state.heroEdit; state.heroEdit = null;
      supabaseAvailable = true; window.__sb = { client: {} };
      state.discordUser = { id: 'outro-uid', username: 'Fulano' };
      const outro = { admin: isHeroAdmin(), ...view() };
      state.discordUser = { id: window.ADMIN_DISCORD_ID, username: 'Dono' };
      const dono = { admin: isHeroAdmin(), ...view() };
      startHeroEdit('detail', id); const editouDono = !!state.heroEdit; state.heroEdit = null;
      state.discordUser = null; supabaseAvailable = false; window.__sb = undefined;
      const limpo = cleanFrames({ 'c_ok': { x: 250, y: -5, z: 9 }, 'c_ruim': { x: 'a', y: 1, z: 1 }, 'x y': { x: 1, y: 1, z: 1 } });
      return { semLogin, outro, dono, editouSemLogin, editouDono, limpo };
    })()`);
    assert.deepStrictEqual(r.semLogin, { admin:false, ficha:false, lista:false });
    assert.deepStrictEqual(r.outro, { admin:false, ficha:false, lista:false });
    assert.deepStrictEqual(r.dono, { admin:true, ficha:true, lista:true });
    assert.strictEqual(r.editouSemLogin, false);
    assert.strictEqual(r.editouDono, true);
    assert.deepStrictEqual(r.limpo, { c_ok: { x:100, y:0, z:4 } }, 'só números válidos, dentro dos limites');
  });

  await test('Copiar link do guerreiro: vai para a página própria (p/<nome>.html, preview no WhatsApp/Discord) e cada página tem imagem de preview 1200x630', () => {
    const fs = require('fs'), path = require('path');
    const r = evalIn(sandbox, `(() => {
      const tinha = typeof location !== 'undefined';
      if(!tinha) globalThis.location = { origin: 'https://zenkyo.com.br', pathname: '/' };
      const c = state.characters.find(x => x.name === 'Vegetto (SS4)');
      const u = charShareUrl(c.id);
      const criado = { id: 'c_custom_xyz', name: 'Teste Do Dono', rarity: 'SR', type: 'Ataque', tags: [], skill: {}, supreme: {}, combo: {} };
      state.characters.push(criado); const uc = charShareUrl('c_custom_xyz'); state.characters.pop();
      if(!tinha) delete globalThis.location;
      return { u, uc };
    })()`);
    assert.ok(/\/p\/vegetto-ss4\.html$/.test(r.u), 'link do guerreiro do site aponta para a página própria: ' + r.u);
    assert.ok(/#\/guerreiro\/teste-do-dono$/.test(r.uc), 'guerreiro criado pelo dono (sem página) mantém o link com #: ' + r.uc);
    const html = fs.readFileSync(path.join(__dirname, 'p', 'vegetto-ss4.html'), 'utf8');
    assert.ok(html.includes('og:image" content="https://zenkyo.com.br/og/vegetto-ss4.jpg"') && html.includes('twitter:card'), 'a página usa og/<nome>.jpg e twitter:card');
    assert.ok(fs.existsSync(path.join(__dirname, 'og', 'vegetto-ss4.jpg')));
  });

  await test('Filtros de raridade e LR: Limitado, Lendário e Ultimate são exatos; LR só quem tem LR — em Personagens, Tier List, Coleção e elenco de Combos', () => {
    const r = evalIn(sandbox, `(() => {
      const bk = { f: { ...state.filters }, sf: JSON.stringify(state.sf), tr: state.tierRarity, tl: state.tierLR };
      const limpa = () => { state.filters = { search:'', rarity:null, lr:null, type:null, affinity:null, element:null }; ['chars','coll','roster','tier'].forEach(s => { state.sf[s] = { tags:[], trig:[], eff:[] }; }); state.tierRarity = state.tierLR = ''; };
      const total = state.characters.length, comLR = state.characters.filter(temLR);
      const passa = fn => state.characters.filter(fn);
      limpa();
      const out = { nLR: comLR.length, lrSoSSR: comLR.every(c => c.rarity.startsWith('SSR')), personagens: {}, sf: {}, tier: {} };
      ['Ultimate','Lendário','Limitado'].forEach(v => { limpa(); state.filters.rarity = v; const l = passa(matchesFilters); out.personagens[v] = l.length > 0 && l.every(c => c.rarity === 'SSR [' + v + ']') && l.length === passa(c => c.rarity === 'SSR [' + v + ']').length; });
      limpa(); state.filters.rarity = 'SSR'; out.ssrTodos = passa(matchesFilters).length === passa(c => c.rarity.startsWith('SSR')).length;
      limpa(); state.filters.lr = 'LR'; out.charsLR = passa(matchesFilters).length === comLR.length;
      limpa(); state.sf.coll.rar = ['Ultimate','Limitado']; out.sf.ou = passa(c => matchSF(c, state.sf.coll)).every(c => /Ultimate|Limitado/.test(c.rarity)) && passa(c => matchSF(c, state.sf.coll)).length > 0;
      limpa(); state.sf.roster.lr = ['LR']; out.sf.lr = passa(c => matchSF(c, state.sf.roster)).length === comLR.length;
      limpa(); state.tierLR = 'LR'; state.tierRarity = 'Lendário'; const t = passa(matchesTierFilter); out.tier.ok = t.every(c => temLR(c) && c.rarity === 'SSR [Lendário]'); out.tier.ativo = tierFilterActive();
      limpa(); state.sf.open.coll = true; const htmlColl = renderSF('coll'); state.sf.open.chars = true; const htmlChars = renderSF('chars'); state.sf.open = {};
      out.html = { coll: /data-grp="rar"/.test(htmlColl) && /data-grp="lr"/.test(htmlColl), charsSemDuplicar: !/data-grp="rar"/.test(htmlChars) };
      out.lista = LIST_FILTER_GROUPS.map(g => g[1] + ':' + g[2].join(',')).slice(0, 2);
      state.filters = bk.f; state.sf = JSON.parse(bk.sf); state.tierRarity = bk.tr; state.tierLR = bk.tl;
      return out;
    })()`);
    assert.ok(r.nLR > 0 && r.lrSoSSR, 'há guerreiros com LR e todos são SSR');
    assert.deepStrictEqual(r.personagens, { Ultimate:true, 'Lendário':true, Limitado:true });
    assert.ok(r.ssrTodos, '"SSR" continua valendo para todos os SSR');
    assert.ok(r.charsLR && r.sf.lr && r.sf.ou, 'LR e raridades filtram em Personagens, Coleção e elenco');
    assert.ok(r.tier.ok && r.tier.ativo, 'Tier List combina LR com raridade');
    assert.ok(r.html.coll && r.html.charsSemDuplicar, 'Coleção/Combos ganham raridade e LR no Filtro de pesquisa; Personagens não duplica');
    assert.deepStrictEqual(r.lista, ['rarity:Ultimate,Lendário,Limitado,SSR,SR,R', 'lr:LR']);
  });

  await test('Guias do jogo: lista, busca, leitura de cada guia e HTML escapado', () => {
    const fs = require('fs'), path = require('path');
    const json = fs.readFileSync(path.join(__dirname, 'guias', 'guias.json'), 'utf8');
    const r = evalIn(sandbox, `(() => {
      guiasData = JSON.parse(${JSON.stringify(json)});
      state.tab = 'guias'; state.guiasView = 'sistemas'; state.guideId = null; state.guideQuery = '';
      const lista = renderGuiasTab();
      const cards = (lista.match(/class="kz-gl-card"/g) || []).length;
      const achou = guideSearch('pedras essência').map(x => x.g.id);
      const semResultado = guideSearch('zzzxxxqqq').length;
      const leitura = guiasData.guias.map(g => { state.guideId = g.id; const h = renderGuiasTab(); return { id: g.id, secoes: (h.match(/class="kz-gr-sec"/g) || []).length, tabelas: (h.match(/class="kz-gt"/g) || []).length, voltar: h.includes('id="guideBackBtn"') }; });
      guiasData.guias[0].titulo = '<img src=x onerror=alert(1)>'; guiasData.guias[0].secoes[0].blocos[0] = { t: 'p', x: '<script>alert(1)<\\/script>' };
      state.guideId = guiasData.guias[0].id; const xss = renderGuiasTab(); state.guideId = null; const xssLista = renderGuiasTab();
      const combos = (state.guiasView = 'combos', renderGuiasTab().includes('kz-guide-grid'));
      state.guiasView = 'sistemas'; state.guideId = null; guiasData = null;
      return { cards, achou, semResultado, leitura, xssOk: !xss.includes('<img src=x') && !xss.includes('<script>') && !xssLista.includes('<img src=x'), combos };
    })()`);
    assert.strictEqual(r.cards, 13);
    assert.ok(r.achou.includes('supremo') && r.achou.length < 13, 'busca por "pedras essência" acha só alguns guias');
    assert.strictEqual(r.semResultado, 0);
    assert.strictEqual(r.leitura.length, 13);
    r.leitura.forEach(x => { assert.ok(x.secoes >= 4 && x.tabelas >= 3 && x.voltar, 'guia ' + x.id + ' sem seções/tabelas'); });
    assert.ok(r.xssOk, 'título e texto dos guias precisam sair escapados');
    assert.ok(r.combos, 'a aba "Combos e formação" continua existindo');
  });

  await test('Sinergias: duplas nomeadas, grupos e uso na montagem automática e nas sugestões', () => {
    const r = evalIn(sandbox, `(() => {
      const id = n => state.characters.find(c => c.name === n).id;
      const dupla = synergyReport([id('Goku SS4'), id('Vegeta SS4')]);
      const sozinho = synergyReport([id('Goku SS4')]);
      const malignos = ['Goku Black (Rose)', 'Cell', 'Cooler Dourado', 'Janemba'].map(id);
      const grupo = synergyReport(malignos);
      const misto = synergyReport([id('Goku Black (Rose)'), id('Goku SSGSS')]);
      const ribri2 = synergyReport([id('Ribrianne'), id('Android 18')]).ativos.some(a => a.nome === 'Ribrianne');
      const vegs = synergyReport([id('Goku'), id('Vegeta SSGSS')]).ativos.some(a => a.nome === 'Goku');
      const black = synergyReport([id('Kuririn'), id('Goku Black')]).ativos.some(a => a.nome === 'Kuririn' && a.txt.includes('Goku'));
      // montagem automática no modo "Mais sinergias" a partir do Goku SS4 traz o Vegeta SS4
      const bak = [...state.team];
      state.team = [id('Goku SS4'), null, null, null, null, null];
      const opts = buildTeamOptions('sinergias', 'all', 3);
      const comVegeta = opts.some(o => o.team.includes(id('Vegeta SS4')));
      const recs = recommendForTeam(8).map(x => x.char.name);
      state.team = bak;
      return { dupla: dupla.ativos.length, duplaTotal: dupla.total, sozinho: sozinho.total, grupoTotal: grupo.total, grupoAtivos: grupo.ativos.length, misto: misto.ativos.map(a => a.nome), ribri2, vegs, black, comVegeta, recVegeta: recs.includes('Vegeta SS4'), norm: synergyNorm([id('Goku SS4'), id('Vegeta SS4')]) };
    })()`);
    assert.strictEqual(r.dupla, 2, 'Goku SS4 e Vegeta SS4 se ativam os dois');
    assert.strictEqual(r.sozinho, 0);
    assert.ok(r.grupoTotal > 1 && r.grupoAtivos === 4, 'quatro Malignos que fortalecem Malignos');
    assert.deepStrictEqual(r.misto, [], 'Goku SSGSS não é Maligno: nada ativa');
    assert.strictEqual(r.ribri2, false, 'Ribrianne precisa de 3 Guerreiras');
    assert.strictEqual(r.vegs, true, 'Goku conta qualquer Vegeta');
    assert.strictEqual(r.black, false, 'Kuririn não conta o Goku Black como Goku');
    assert.ok(r.norm > 0 && r.norm <= 1);
    assert.ok(r.comVegeta, 'modo Mais sinergias completa o Goku SS4 com o Vegeta SS4');
    assert.ok(r.recVegeta, 'Vegeta SS4 aparece nas sugestões para quem tem o Goku SS4');
  });

  await test('Efeitos leves: no celular/aparelho fraco a arte não troca sozinha e perde as camadas extras; no computador fica completo', () => {
    const fs = require('fs'), path = require('path');
    const r = evalIn(sandbox, `(() => {
      const antes = globalThis.document;
      const com = cls => { globalThis.document = { documentElement: { classList: { contains: c => cls.includes(c) } } }; };
      com([]);
      const completo = { semAuto: nvReduceMotion(), aura: nvAuraImgs('x.webp').includes('class="a1"') && nvAuraImgs('x.webp').includes('class="a2"') };
      com(['nv-lite']);
      const leve = { semAuto: nvReduceMotion(), aura: nvAuraImgs('x.webp'), eco: nvEco() };
      com(['nv-lite', 'nv-eco']);
      const eco = { eco: nvEco() };
      globalThis.document = antes;
      return { completo, leve, eco };
    })()`);
    assert.strictEqual(r.completo.semAuto, false, 'no computador a arte continua trocando sozinha');
    assert.ok(r.completo.aura, 'no computador a arte tem as camadas de aura e contorno');
    assert.strictEqual(r.leve.semAuto, true, 'no modo leve a troca automática fica desligada');
    assert.strictEqual(r.leve.aura, '', 'no modo leve a arte não carrega as camadas extras');
    assert.strictEqual(r.leve.eco, false);
    assert.strictEqual(r.eco.eco, true);
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, 'visual-novo.css'), 'utf8');
    assert.ok(/classList\.toggle\('nv-lite'/.test(html) && /max-width:700px/.test(html.slice(html.indexOf('id="kzVisual"'), html.indexOf('</script>', html.indexOf('id="kzVisual"')))), 'o <head> liga nv-lite no celular');
    ['html.nv-lite .kz-nv-rays{animation:none', 'html.nv-eco .kz-nv-em{display:none', '.nv-paused *::after{animation-play-state:paused'].forEach(t => assert.ok(css.replace(/\s+/g, ' ').includes(t.replace(/\s+/g, ' ')) || css.includes(t), 'CSS leve precisa conter: ' + t));
  });

  await test('Doar com Mercado Pago: valores, nome/anônimo, chamada da função mp-doacao e volta do pagamento', async () => {
    runIn(sandbox, `window.__mpRes = null; (async () => {
      const antes = { sb: window.__sb, av: supabaseAvailable, loc: window.location, d: JSON.parse(JSON.stringify(state.mpDoacao)) };
      const chamadas = [];
      let destino = null;
      supabaseAvailable = true;
      window.__sb = { client: { functions: { invoke: (f, o) => { chamadas.push([f, o.body]); return Promise.resolve({ data: { init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1' }, error: null }); } } } };
      state.discordUser = null; state.tab = 'doar';
      const html = renderDoarTab();
      const temBotao = /data-mp-checkout-cta="checkout-pro"/.test(html) && html.includes('Doar com Mercado Pago');
      const semLivepix = !/livepix/i.test(html);
      // valor inválido não chama a função
      state.mpDoacao = { valor:20, outro:true, outroValor:'2', nome:'', anonimo:false, estado:'', msg:'' };
      const invalido = await criarPreferenceMP('mp-doacao');
      const msgInvalido = state.mpDoacao.msg;
      // valor válido, com nome sem login
      state.mpDoacao = { valor:50, outro:false, outroValor:'', nome:'  Kuririn  ', anonimo:false, estado:'', msg:'' };
      const ok = await criarPreferenceMP('mp-doacao');
      // anônimo não manda o nome
      state.mpDoacao = { valor:10, outro:false, outroValor:'', nome:'Kuririn', anonimo:true, estado:'', msg:'' };
      await criarPreferenceMP('mp-doacao');
      // resposta com endereço estranho é recusada
      window.__sb.client.functions.invoke = () => Promise.resolve({ data: { init_point: 'https://exemplo.com/pagar' }, error: null });
      state.mpDoacao = { valor:20, outro:false, outroValor:'', nome:'', anonimo:false, estado:'', msg:'' };
      const estranho = await criarPreferenceMP('mp-doacao');
      const out = { temBotao, semLivepix, invalido, msgInvalido, chamadas, ok, estranho, estadoEstranho: state.mpDoacao.estado };
      supabaseAvailable = antes.av; window.__sb = antes.sb; state.mpDoacao = antes.d; state.mpRetorno = null;
      return out;
    })().then(v => { window.__mpRes = v; });`);
    await new Promise(res => setTimeout(res, 60));
    const r = evalIn(sandbox, 'window.__mpRes') || {};
    assert.ok(r.temBotao, 'botão "Doar com Mercado Pago" marcado com data-mp-checkout-cta');
    assert.ok(r.semLivepix, 'o LivePix saiu da aba Doar');
    assert.strictEqual(r.invalido, null);
    assert.ok(/entre R\$ 5/.test(r.msgInvalido), 'valor fora do limite mostra mensagem');
    assert.strictEqual(r.chamadas.length, 2, 'só os pedidos válidos chamam a função');
    assert.strictEqual(r.chamadas[0][0], 'mp-doacao');
    assert.deepStrictEqual(r.chamadas[0][1], { valor: 50, nome: 'Kuririn', anonimo: false });
    assert.deepStrictEqual(r.chamadas[1][1], { valor: 10, nome: '', anonimo: true });
    assert.ok(/^https:\/\/www\.mercadopago\.com\.br\//.test(r.ok.init_point));
    assert.strictEqual(r.estranho, null, 'só aceita init_point do Mercado Pago');
    assert.strictEqual(r.estadoEstranho, 'erro');
    const fs = require('fs'), path = require('path');
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
    assert.ok(!/livepix/i.test(csp), 'CSP sem o quadro da LivePix');
  });

  await test('Doar em inglês pelo Ko-fi: código do perfil, botão para o Ko-fi, sem PayPal e função/migração do webhook no lugar', () => {
    const fs = require('fs'), path = require('path');
    assert.strictEqual(evalIn(sandbox, "kofiCodigo('1a2b3c4d-0000-4000-8000-000000000000')"), 'ZK-1A2B3C4D');
    assert.strictEqual(evalIn(sandbox, "kofiCodigo('')"), '');
    assert.strictEqual(evalIn(sandbox, "kofiCodigo('zzzzzzzz-1')"), '', 'id que não é hexadecimal não gera código');
    const html = evalIn(sandbox, `(() => { const antes = state.discordUser; state.discordUser = { id: '1a2b3c4d-0000-4000-8000-000000000000' };
      const logado = kofiDoacaoHtml(); state.discordUser = null; const visitante = kofiDoacaoHtml(); state.discordUser = antes; return { logado, visitante }; })()`);
    assert.ok(html.logado.includes('ZK-1A2B3C4D') && html.logado.includes('id="kofiCopiar"'), 'logado vê o código e o botão de copiar');
    assert.ok(!html.visitante.includes('kofiCopiar') && /kofiAtualizar/.test(html.visitante), 'visitante não tem código, mas vê o botão de atualizar o mural');
    assert.ok(/id="kofiBtn"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/.test(html.logado), 'o botão abre o Ko-fi em outra aba, sem passar o opener');
    const app = fs.readFileSync(path.join(__dirname, 'js/app.js'), 'utf8');
    assert.ok(!/paypal/i.test(app), 'sem caminho do PayPal no site');
    const url = (app.match(/const KOFI_URL = '([^']*)'/) || [])[1];
    assert.ok(url === '' || new RegExp('^https:[/][/]ko-fi[.]com[/][A-Za-z0-9_.-]+[/]?$').test(url), 'KOFI_URL vazio (em breve) ou o endereço da página do Ko-fi');
    const fn = fs.readdirSync(path.join(__dirname, '_supabase/functions'));
    assert.ok(fn.includes('kofi-webhook') && !fn.some(n => /paypal|stripe/.test(n)), 'só a função do Ko-fi para doação internacional');
    const web = fs.readFileSync(path.join(__dirname, '_supabase/functions/kofi-webhook/index.ts'), 'utf8');
    assert.ok(/verification_token/.test(web) && /KOFI_VERIFICATION_TOKEN/.test(web) && /registrar_apoio_kofi/.test(web) && web.includes('ZK-'), 'webhook confere o token e usa a função do banco');
    const mig = fs.readFileSync(path.join(__dirname, '_supabase/migrations/20261030_kofi_doacoes.sql'), 'utf8');
    assert.ok(mig.includes('create or replace function public.registrar_apoio_kofi') && mig.includes("'kofi'") && mig.includes('registrar_apoio_mp(ref, p_txn, p_valor)'), 'migração com a função do Ko-fi que reaproveita registrar_apoio_mp');
    assert.ok(!fs.readdirSync(path.join(__dirname, '_supabase/migrations')).some(n => /paypal/.test(n)), 'migração do PayPal removida');
  });

  await test('Aba Admin: só o dono vê, totais descontam devoluções, filtros e busca, anônimo sem nome', () => {
    const r = evalIn(sandbox, `(() => {
      const antes = { av: supabaseAvailable, sb: window.__sb, u: state.discordUser, a: state.admin };
      supabaseAvailable = true; window.__sb = { client: {} };
      state.discordUser = { id: 'outro-uid', username: 'Fulano' };
      const visitante = renderAdminTab().includes('kz-nva-sec');
      state.discordUser = { id: window.ADMIN_DISCORD_ID, username: 'Dono' };
      const lista = [
        { id:'1', criado:'2026-10-17T10:00:00Z', aprovado_em:'2026-10-17T10:05:00Z', valor:'50.00', devolvido:'0.00', status:'aprovado', metodo:'checkout_pro', anonimo:false, nome:'Ana', user_id:null },
        { id:'2', criado:'2026-10-17T11:00:00Z', aprovado_em:'2026-10-17T11:02:00Z', valor:'30.00', devolvido:'10.00', status:'aprovado', metodo:'checkout_pro', anonimo:false, nome:'Bia', user_id:'u1' },
        { id:'3', criado:'2026-10-17T12:00:00Z', aprovado_em:'2026-10-17T12:01:00Z', valor:'20.00', devolvido:'20.00', status:'devolvido', metodo:'checkout_pro', anonimo:true, nome:null, user_id:null },
        { id:'4', criado:'2026-10-17T13:00:00Z', aprovado_em:null, valor:'10.00', devolvido:'0.00', status:'criado', metodo:'checkout_pro', anonimo:false, nome:null, user_id:null },
        { id:'5', criado:'2026-10-17T14:00:00Z', aprovado_em:null, valor:'10.00', devolvido:'0.00', status:'rejected', metodo:'checkout_pro', anonimo:false, nome:'Caio', user_id:null },
      ];
      state.admin = { lista, carregando:false, erro:'', filtro:'pagas', busca:'' };
      const html = renderAdminTab();
      const res = admResumo(lista);
      const out = {
        visitante, dono: html.includes('kz-nva-sec'), temPainelMural: html.includes('id="addDonorBtn"'),
        res,
        pagas: admFiltrar(lista, 'pagas', '').map(d => d.id),
        devolvidas: admFiltrar(lista, 'devolvidas', '').map(d => d.id),
        aguardando: admFiltrar(lista, 'aguardando', '').map(d => d.id),
        recusadas: admFiltrar(lista, 'recusadas', '').map(d => d.id),
        todas: admFiltrar(lista, 'todas', '').length,
        busca: admFiltrar(lista, 'todas', 'bi').map(d => d.id),
        anonimoNaLista: /anônimo/.test(admLinhaHtml(lista[2])),
        semEmail: !/@/.test(html),
        rotulos: ['aprovado','criado','rejected','devolvido','estornado','xyz'].map(x => admStatusInfo(x)[0]),
        limpaveis: { depois: admLimpaveis(lista, Date.parse('2026-10-19T00:00:00Z')), antes: admLimpaveis(lista, Date.parse('2026-10-17T13:30:00Z')) },
      };
      supabaseAvailable = antes.av; window.__sb = antes.sb; state.discordUser = antes.u; state.admin = antes.a;
      return out;
    })()`);
    assert.strictEqual(r.visitante, false, 'quem não é o dono não vê a aba');
    assert.ok(r.dono && r.temPainelMural, 'o dono vê as doações e o painel do mural');
    assert.deepStrictEqual(r.res, { recebido: 70, devolvido: 30, pagas: 3, aguardando: 1 }, 'recebido = pago menos devolvido');
    assert.deepStrictEqual(r.pagas, ['1', '2', '3']);
    assert.deepStrictEqual(r.devolvidas, ['3']);
    assert.deepStrictEqual(r.aguardando, ['4']);
    assert.deepStrictEqual(r.recusadas, ['5']);
    assert.strictEqual(r.todas, 5);
    assert.deepStrictEqual(r.busca, ['2'], 'a busca é por nome');
    assert.ok(r.anonimoNaLista, 'anônimo aparece como anônimo');
    assert.ok(r.semEmail, 'nenhum e-mail aparece na aba');
    assert.deepStrictEqual(r.rotulos, ['Aprovado', 'Aguardando', 'Recusado', 'Devolvido', 'Estornado', 'xyz']);
    assert.deepStrictEqual(r.limpaveis, { depois: 2, antes: 0 }, 'só pedidos não pagos com mais de 1 dia entram na limpeza');
  });

  console.log('\n[Idioma: português / inglês]');

  // Carrega i18n.js + os dicionários numa página falsa com o <html lang> pedido (como o navegador faria).
  const carregaIdioma = (lang, arquivos) => {
    const fs = require('fs'), path = require('path'), vm = require('vm');
    const ctx = { document: { documentElement: { getAttribute: () => lang }, getElementById: () => null }, location: { hash: '' }, addEventListener(){} };
    ctx.window = ctx;
    vm.createContext(ctx);
    ['js/i18n.js', ...arquivos].forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), ctx, { filename: f }));
    return ctx;
  };

  await test('Idioma: o site principal fica em português; kzt troca {variáveis} e devolve a chave se ela não existir', () => {
    assert.strictEqual(evalIn(sandbox, 'KZ_LANG'), 'pt');
    assert.strictEqual(evalIn(sandbox, "kzt('meta.titulo')"), 'Zenkyo — guerreiros, combos e tier list');
    assert.strictEqual(evalIn(sandbox, "kzAddLang('pt', { 'teste.vars': 'Olá, {nome}! {nao}' }), kzt('teste.vars', { nome: 'Ana' })"), 'Olá, Ana! {nao}');
    assert.strictEqual(evalIn(sandbox, "kzt('chave.que.nao.existe')"), 'chave.que.nao.existe');
  });

  await test('Idioma: em /en/ o texto vem do inglês e o que ainda não foi traduzido cai no português', () => {
    const en = carregaIdioma('en', ['js/lang/pt.js', 'js/lang/en.js']);
    assert.strictEqual(en.KZ_LANG, 'en');
    assert.strictEqual(en.kzt('meta.titulo'), 'Zenkyo — warriors, combos and tier list');
    en.kzAddLang('pt', { 'teste.so_pt': 'Só em português' });
    assert.strictEqual(en.kzt('teste.so_pt'), 'Só em português', 'sem tradução, mostra o português (nunca a chave crua)');
    const pt = carregaIdioma('pt-BR', ['js/lang/pt.js', 'js/lang/en.js']);
    assert.strictEqual(pt.KZ_LANG, 'pt');
    assert.strictEqual(pt.kzt('meta.titulo'), 'Zenkyo — guerreiros, combos e tier list', 'página em português ignora o dicionário inglês');
  });

  await test('Idioma: textos do jogo em inglês — toda chave existe nos dados, números e [termos] batem, e o que falta cai no português', () => {
    const fs = require('fs'), vm = require('vm');
    const dados = {};
    ['js/lang/dados-en.js', 'js/lang/dados-en-extra.js'].forEach(f => vm.runInNewContext(fs.readFileSync(f, 'utf8'), { kzAddDados: o => Object.assign(dados, o) }));
    const fonte = fs.readFileSync('js/dados.js', 'utf8') + fs.readFileSync('js/vinculos.js', 'utf8') + fs.readFileSync('js/almas.js', 'utf8') + fs.readFileSync('js/app.js', 'utf8');
    const solta = [], difere = [];
    const nums = s => (String(s).replace(/(\d),(\d)/g, '$1.$2').match(/\d+(?:\.\d+)?/g) || []).sort().join(',');
    const cols = s => (String(s).match(/\[[^\]]+\]/g) || []).length;
    Object.entries(dados).forEach(([pt, en]) => {
      const bruto = JSON.stringify(pt).slice(1, -1).replace(/\\u00([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      if(!fonte.includes(pt) && !fonte.includes(bruto) && !fonte.includes(pt.replace(/'/g, "\\'"))) solta.push(pt.slice(0, 50));
      if(nums(pt) !== nums(en) || cols(pt) !== cols(en)) difere.push(pt.slice(0, 50));
    });
    assert.deepStrictEqual(solta, [], 'traduções de texto que não existe mais nos dados: ' + solta.slice(0, 5).join(' | '));
    assert.deepStrictEqual(difere, [], 'números ou [termos] diferentes do português: ' + difere.slice(0, 5).join(' | '));
    const en = carregaIdioma('en', ['js/lang/pt.js', 'js/lang/en.js', 'js/lang/dados-en.js']);
    assert.strictEqual(en.kzTrad('texto que ninguém traduziu'), 'texto que ninguém traduziu');
  });

  await test('Idioma: toda chave do inglês existe no português (sem chave órfã ou com erro de digitação)', () => {
    const ctx = carregaIdioma('en', ['js/lang/pt.js', 'js/lang/en.js']);
    const pt = Object.keys(ctx.kzLangTextos.pt), en = Object.keys(ctx.kzLangTextos.en);
    const orfas = en.filter(k => !pt.includes(k));
    assert.deepStrictEqual(orfas, [], 'chaves só no inglês: ' + orfas.join(', '));
    assert.ok(pt.length > 0 && en.length > 0);
  });

  await test('Idioma: toda chave usada em kzt(...) no app.js existe no dicionário em português (sem chave esquecida ou com erro de digitação)', () => {
    const fs = require('fs'), path = require('path');
    const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
    const ctx = carregaIdioma('pt', ['js/lang/pt.js']);
    const tem = new Set(Object.keys(ctx.kzLangTextos.pt));
    const usadas = new Set();
    for(let i = app.indexOf('kzt('); i >= 0; i = app.indexOf('kzt(', i + 4)){
      // primeiro argumento: até a vírgula (ou o fecha-parêntese) do mesmo nível
      let d = 0, fim = i + 4, q = null;
      for(; fim < app.length; fim++){
        const ch = app[fim];
        if(q){ if(ch === '\\') fim++; else if(ch === q) q = null; continue; }
        if(ch === "'" || ch === '"' || ch === '`'){ q = ch; continue; }
        if(ch === '(' || ch === '[' || ch === '{') d++;
        else if(ch === ')' || ch === ']' || ch === '}'){ if(d === 0) break; d--; }
        else if(ch === ',' && d === 0) break;
      }
      const arg = app.slice(i + 4, fim);
      for(const m of arg.matchAll(/'([a-zA-Z][\w]*(?:\.[\w]+)+)'/g)) usadas.add(m[1]);
    }
    const faltam = [...usadas].filter(k => !tem.has(k));
    assert.deepStrictEqual(faltam, [], 'chaves usadas e sem texto em pt.js: ' + faltam.join(', '));
    assert.ok(usadas.size > 300, 'esperava centenas de chaves em uso, achei ' + usadas.size);
  });

  await test('Idioma: en/index.html (gerado) tem lang="en", base na raiz, canonical próprio, en.js e o seletor voltando para o português', () => {
    const fs = require('fs'), path = require('path');
    const pt = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const en = fs.readFileSync(path.join(__dirname, 'en', 'index.html'), 'utf8');
    assert.ok(/<html lang="en">/.test(en) && /<html lang="pt-BR">/.test(pt));
    assert.ok(en.includes('<base href="../">') && !pt.includes('<base'), 'só a página em inglês precisa do <base>, porque mora em /en/');
    assert.ok(en.includes('<link rel="canonical" href="https://zenkyo.com.br/en/">') && pt.includes('<link rel="canonical" href="https://zenkyo.com.br/">'));
    assert.ok(/hreflang="pt-BR" href="https:\/\/zenkyo\.com\.br\/"/.test(pt) && /hreflang="en" href="https:\/\/zenkyo\.com\.br\/en\/"/.test(pt), 'as duas páginas se apontam com hreflang');
    assert.ok(/<script src="js\/lang\/en\.js\?v=[0-9a-f]+"><\/script>/.test(en) && !pt.includes('lang/en.js'), 'o dicionário inglês só carrega em /en/');
    assert.ok(/id="langSwitch" href="en\/"/.test(pt) && /id="langSwitch" href=".\/"/.test(en), 'o seletor leva para o outro idioma');
    const ordem = h => ['js/i18n.js', 'js/lang/pt.js', 'js/dados.js', 'js/app.js'].map(f => h.indexOf('<script src="' + f));
    [pt, en].forEach(h => { const o = ordem(h); assert.ok(o.every(i => i > 0) && o.every((i, n) => n === 0 || i > o[n - 1]), 'i18n e dicionário carregam antes de dados.js e app.js'); });
    assert.strictEqual(pt.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)[1], en.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)[1], 'mesma CSP nas duas páginas');
  });

  console.log(`\n${passed} passaram, ${failed} falharam.`);
  if(failed > 0) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
