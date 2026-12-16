/**
 * Проверка схемы тренажёра type=schema и симуляция нагрузки.
 * Общий код для браузера и Node без зависимостей и без I/O (UMD).
 * Node: const V = require('./schema-validate.js') - сервер подгружает lib/schema-*.js через require.
 * Браузер: modules/schema/validator.js получает исходник (GET /api/schema/validator) и исполняет
 * его с module-шимом, либо подключи <script src> - тогда API в window.RecallSchema.
 *
 * Схема ученика: {nodes:[{id,type,label?,instances?,props?:{hit_ratio?,rps?,latency_ms?,lag_ms?}}],
 *                 edges:[{from,to,protocol?,label?}]}
 * Каталог - public/modules/schema/components.json.
 *
 * Модель трафика (упрощение для учёбы):
 * - чтения и записи из requirements стартуют в узлах client поровну;
 * - router (lb, gateway, dns) делит поток между детьми по числу экземпляров;
 * - app (service, worker, agent, tool_server) шлёт поток в каждую группу детей одного типа
 *   (fan-out), внутри группы - делёж по экземплярам; чтение сначала идёт в кэш (cache-aside),
 *   промахи - в БД; запись идёт в очередь, если она есть, иначе в primary/шарды;
 *   чтение в SQL - на реплики, если сервис с ними соединён, иначе на primary/шарды;
 * - cache/cdn отдаёт hit_ratio, промахи шлёт своим детям (read-through) или возвращает
 *   родителю (cache-aside);
 * - queue/stream - асинхронно: путь ответа клиенту заканчивается на очереди; повторный заход
 *   доставки в узел, через который запрос уже прошёл (шлюз подписан на шину), - конец доставки, не цикл;
 * - запись идёт в источник правды: в LLM (llm_gateway, llm_api) она не уходит - модель не хранит
 *   состояние, её вызов учтён в чтении; производные индексы (search, vector_db) не получают запись
 *   напрямую, если у сервиса есть очередь или SQL - их обновляет индексатор;
 * - хранилище с ребром в очередь (CDC, событие о загрузке) отдаёт ей запись асинхронно;
 * - router с кэшем: llm_gateway читает кэш ответов (cache-aside, промахи - к моделям), прочие
 *   роутеры обращаются к кэшу сбоку (лимит, сессия) - кэш видит весь поток, поток идёт дальше;
 *   очереди у роутера получают асинхронную копию потока (учёт, аудит) и не делят его;
 * - primary реплицирует запись на соединённые с ним реплики (нагрузка + lag);
 * - side (scheduler, monitoring) в трафике не участвует.
 */
(function (root) {
  'use strict';


  const RULE_KINDS = [
    'requires_component', 'no_spof', 'path', 'forbid_edge', 'edge_protocol',
    'capacity', 'writes_to_primary', 'read_from_cache_first', 'latency',
  ];

  const EPS = 1e-9;
  const MAX_PATHS = 20000;
  const MAX_PUSH = 50000; // бюджет вызовов push: полносвязные app-слои дают экспоненту путей
  const SQL_TYPES = new Set(['db_primary', 'db_replica', 'db_shard']);
  const LLM_TYPES = new Set(['llm_gateway', 'llm_api']);
  const DERIVED_TYPES = new Set(['search', 'vector_db']);
  const CACHE_ASIDE_ROUTERS = new Set(['llm_gateway']);

  function catalogIndex(catalog) {
    if (catalog && catalog._index) return catalog._index;
    const idx = new Map();
    for (const c of (catalog && catalog.components) || []) idx.set(c.id, c);
    if (catalog) Object.defineProperty(catalog, '_index', { value: idx, enumerable: false });
    return idx;
  }

  function num(v, d) {
    return typeof v === 'number' && Number.isFinite(v) ? v : d;
  }

  function round(v, d = 0) {
    const k = 10 ** d;
    return Math.round(v * k) / k;
  }

  function fmt(n) {
    if (!Number.isFinite(n)) return '∞';
    return Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ');
  }

  /** Нормализует схему и строит индексы. Ошибки формата - в errors. */
  function normalizeSchema(schema, catalog) {
    const idx = catalogIndex(catalog);
    const errors = [];
    const nodes = [];
    const byId = new Map();
    for (const raw of (schema && schema.nodes) || []) {
      if (!raw || !raw.id) { errors.push({ code: 'node_without_id', message: 'узел без id' }); continue; }
      if (byId.has(raw.id)) { errors.push({ code: 'duplicate_node', message: `повтор id узла ${raw.id}`, nodes: [raw.id] }); continue; }
      const comp = idx.get(raw.type);
      if (!comp) errors.push({ code: 'unknown_type', message: `неизвестный тип компонента: ${raw.type}`, nodes: [raw.id] });
      const n = {
        id: raw.id,
        type: raw.type,
        label: raw.label || (comp ? comp.title : raw.type),
        instances: Math.max(1, Math.floor(num(raw.instances, 1))),
        props: raw.props || {},
        comp: comp || { id: raw.type, role: 'app', rps: 1000, latency_ms: 10 },
      };
      nodes.push(n);
      byId.set(n.id, n);
    }
    const edges = [];
    const seen = new Set();
    for (const raw of (schema && schema.edges) || []) {
      if (!raw || !byId.has(raw.from) || !byId.has(raw.to)) {
        errors.push({ code: 'dangling_edge', message: `ребро ссылается на несуществующий узел: ${raw && raw.from} -> ${raw && raw.to}` });
        continue;
      }
      if (raw.from === raw.to) { errors.push({ code: 'self_loop', message: `петля на узле ${raw.from}`, nodes: [raw.from] }); continue; }
      const key = `${raw.from}>${raw.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ from: raw.from, to: raw.to, protocol: raw.protocol || byId.get(raw.to).comp.default_protocol || 'http', label: raw.label || '' });
    }
    const out = new Map(nodes.map((n) => [n.id, []]));
    const inc = new Map(nodes.map((n) => [n.id, []]));
    for (const e of edges) { out.get(e.from).push(e); inc.get(e.to).push(e); }
    return { nodes, edges, byId, out, inc, errors };
  }

  function capacityOf(n) {
    const per = num(n.props.rps, n.comp.rps);
    if (per == null) return Infinity;
    return per * n.instances;
  }

  function role(n) { return n.comp.role || 'app'; }

  /**
   * Поиск циклов запросов. Не считаются: репликация primary<->replica, доставка из очереди или
   * потока (асинхронное ребро: подписчик получает новое сообщение, а не ждёт ответа на свой
   * запрос) и ребро в client (ответ клиенту, а не новый запрос).
   */
  function findCycles(g) {
    const color = new Map();
    const cycles = [];
    const stack = [];
    const skip = (e) => {
      const a = g.byId.get(e.from); const b = g.byId.get(e.to);
      if ((a.type === 'db_primary' && b.type === 'db_replica') || (a.type === 'db_replica' && b.type === 'db_primary')) return true;
      return role(a) === 'queue' || role(b) === 'source';
    };
    function dfs(id) {
      color.set(id, 1); stack.push(id);
      for (const e of g.out.get(id)) {
        if (skip(e)) continue;
        const c = color.get(e.to) || 0;
        if (c === 1) cycles.push(stack.slice(stack.indexOf(e.to)).concat(e.to));
        else if (c === 0) dfs(e.to);
      }
      stack.pop(); color.set(id, 2);
    }
    for (const n of g.nodes) if (!color.get(n.id)) dfs(n.id);
    return cycles;
  }

  /** Есть ли направленный путь from -> to (через via, если задан). */
  function reachable(g, startIds, targetPred, viaPred) {
    // состояние: (узел, прошли via)
    const seen = new Set();
    const q = startIds.map((id) => [id, viaPred ? viaPred(g.byId.get(id)) : true, [id]]);
    while (q.length) {
      const [id, via, path] = q.shift();
      const key = `${id}|${via}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (path.length > 1 && via && targetPred(g.byId.get(id))) return path;
      for (const e of g.out.get(id)) {
        const nv = via || (viaPred ? viaPred(g.byId.get(e.to)) : true);
        q.push([e.to, nv, path.concat(e.to)]);
      }
    }
    return null;
  }

  /**
   * Симуляция нагрузки. Возвращает загрузку узлов и рёбер, узкое место, p99 чтения и записи,
   * лаг реплик и пути трафика.
   */
  function simulate(schemaOrGraph, requirements, catalog) {
    const g = schemaOrGraph && schemaOrGraph.byId ? schemaOrGraph : normalizeSchema(schemaOrGraph, catalog);
    const req = requirements || {};
    const rpsRead = num(req.rps_read, 0);
    const rpsWrite = num(req.rps_write, 0);
    const hop = (catalog && catalog.hop_ms) || {};
    const warnings = [];
    const load = new Map(g.nodes.map((n) => [n.id, { read: 0, write: 0, repl: 0 }]));
    const edgeLoad = new Map();
    const paths = [];
    const flags = { writesToReplica: [], uncachedReads: [], deadEnds: new Set(), queueNoConsumer: new Set(), cycleCut: false };
    let pathCount = 0;
    let pushCount = 0;
    let pushCut = false;

    const addEdge = (a, b, cls, amt) => {
      const k = `${a}>${b}`;
      const v = edgeLoad.get(k) || { read: 0, write: 0 };
      v[cls] += amt;
      edgeLoad.set(k, v);
    };
    const children = (id) => g.out.get(id).map((e) => g.byId.get(e.to)).filter((c) => role(c) !== 'side' && role(c) !== 'source');
    const record = (cls, amount, nodes, ctx, end) => {
      if (!ctx.record || amount < EPS) return;
      if (++pathCount > MAX_PATHS) return;
      paths.push({ cls, amount, nodes, end, cached: ctx.cached });
    };
    const splitByInstances = (list, amount) => {
      const total = list.reduce((s, n) => s + n.instances, 0) || 1;
      return list.map((n) => [n, (amount * n.instances) / total]);
    };

    function push(id, cls, amount, path, ctx) {
      if (pushCut) return 0;
      if (++pushCount > MAX_PUSH) { pushCut = true; return 0; }
      if (amount < EPS) return;
      if (path.includes(id)) {
        // асинхронная доставка вернулась в узел, через который запрос уже прошёл: подписка, не цикл
        if (ctx.async) return;
        flags.cycleCut = true;
        record(cls, amount, path, ctx, 'cycle');
        return;
      }
      const n = g.byId.get(id);
      const p = path.concat(id);
      if (path.length) addEdge(path[path.length - 1], id, cls, amount);
      load.get(id)[cls] += amount;
      const r = role(n);
      const kids = children(id);

      if (r === 'storage' || r === 'external') {
        if (cls === 'write' && n.type === 'db_replica') flags.writesToReplica.push(id);
        if (cls === 'read' && SQL_TYPES.has(n.type) && !ctx.cached) flags.uncachedReads.push(id);
        if (cls === 'write' && n.type === 'db_primary') replicate(n, amount);
        // CDC или событие хранилища: запись уходит в очередь асинхронно
        const qs = kids.filter((k) => role(k) === 'queue');
        if (cls === 'write' && qs.length) fanOut(qs, 'write', amount, p, { ...ctx, record: false, async: true });
        // внешний LLM/хранилище может быть прокси дальше, но обычно это конец пути
        const fwd = kids.filter((k) => !(SQL_TYPES.has(n.type) && SQL_TYPES.has(k.type)));
        if (fwd.length && r === 'external') { fanOut(fwd, cls, amount, p, ctx); return; }
        record(cls, amount, p, ctx, 'served');
        return;
      }
      if (r === 'queue') {
        record(cls, amount, p, ctx, 'async');
        if (!kids.length) { flags.queueNoConsumer.add(id); return; }
        const nctx = { ...ctx, record: false, async: true };
        // поток: каждая группа потребителей получает всё; очередь: потребители делят
        if (n.type === 'stream') fanOut(kids, 'write', amount, p, nctx);
        else for (const [k, a] of splitByInstances(kids, amount)) push(k.id, 'write', a, p, nctx);
        return;
      }
      if (r === 'cache') {
        const hr = Math.min(1, Math.max(0, num(n.props.hit_ratio, num(n.comp.hit_ratio, 0))));
        if (cls === 'read') {
          record(cls, amount * hr, p, { ...ctx, cached: true }, 'hit');
          const miss = amount * (1 - hr);
          if (!kids.length) return miss; // cache-aside: промах вернётся родителю
          routeApp(n, kids, cls, miss, p, { ...ctx, cached: true });
          return 0;
        }
        if (!kids.length) { record(cls, amount, p, ctx, 'served'); return 0; }
        routeApp(n, kids, cls, amount, p, ctx);
        return 0;
      }
      if (!kids.length) {
        if (r === 'router' || r === 'source') flags.deadEnds.add(id);
        record(cls, amount, p, ctx, r === 'app' ? 'served' : 'dead_end');
        return;
      }
      if (r === 'router' || r === 'source') { routeRouter(n, kids, cls, amount, p, ctx); return; }
      routeApp(n, kids, cls, amount, p, ctx);
    }

    function fanOut(kids, cls, amount, p, ctx) {
      const groups = new Map();
      for (const k of kids) { if (!groups.has(k.type)) groups.set(k.type, []); groups.get(k.type).push(k); }
      for (const list of groups.values()) for (const [k, a] of splitByInstances(list, amount)) push(k.id, cls, a, p, ctx);
    }

    function routeRouter(n, kids, cls, amount, p, ctx) {
      const caches = kids.filter((k) => role(k) === 'cache' && k.type !== 'cdn');
      const queues = kids.filter((k) => role(k) === 'queue');
      const targets = kids.filter((k) => !caches.includes(k) && !queues.includes(k));
      if (!targets.length) {
        for (const [k, a] of splitByInstances(kids, amount)) push(k.id, cls, a, p, ctx);
        return;
      }
      const actx = { ...ctx, record: false, async: true };
      for (const [q, a] of splitByInstances(queues, amount)) push(q.id, 'write', a, p, actx);
      let rest = amount;
      let restPath = p;
      if (caches.length && cls === 'read' && CACHE_ASIDE_ROUTERS.has(n.type)) {
        rest = 0;
        for (const [c, a] of splitByInstances(caches, amount)) {
          const miss = push(c.id, 'read', a, p, ctx) || 0;
          rest += miss;
          if (miss > EPS) restPath = p.concat(c.id);
        }
      } else if (caches.length) {
        for (const [c, a] of splitByInstances(caches, amount)) push(c.id, cls, a, p, { ...ctx, record: false });
      }
      for (const [k, a] of splitByInstances(targets, rest)) push(k.id, cls, a, restPath, ctx);
    }

    function routeApp(n, kids, cls, amount, p, ctx) {
      const caches = kids.filter((k) => role(k) === 'cache');
      const queues = kids.filter((k) => role(k) === 'queue');
      const sql = kids.filter((k) => SQL_TYPES.has(k.type));
      let others = kids.filter((k) => role(k) !== 'cache' && role(k) !== 'queue' && !SQL_TYPES.has(k.type));
      let handled = false;
      if (cls === 'read') {
        let toSql = amount;
        let missPath = p;
        if (caches.length && (sql.length || !others.length)) {
          toSql = 0;
          for (const [c, a] of splitByInstances(caches, amount)) {
            const miss = push(c.id, 'read', a, p, ctx) || 0;
            toSql += miss;
            if (miss > EPS) missPath = p.concat(c.id);
          }
          handled = true;
          if (!sql.length && toSql > EPS) record('read', toSql, missPath, ctx, 'miss_lost');
        } else if (caches.length) {
          for (const [c, a] of splitByInstances(caches, amount)) {
            const miss = push(c.id, 'read', a, p, ctx) || 0;
            if (miss > EPS) record('read', miss, p.concat(c.id), ctx, 'miss_lost');
          }
        }
        if (sql.length && toSql > EPS) {
          const replicas = sql.filter((k) => k.type === 'db_replica');
          const shards = sql.filter((k) => k.type === 'db_shard');
          const prim = sql.filter((k) => k.type === 'db_primary');
          const targets = replicas.length ? replicas : shards.length ? shards : prim;
          const mctx = missPath !== p ? { ...ctx, cached: true } : ctx;
          for (const [k, a] of splitByInstances(targets, toSql)) push(k.id, 'read', a, missPath, mctx);
          handled = true;
        }
        if (others.length) { fanOut(others, 'read', amount, p, ctx); handled = true; }
      } else {
        // запись - в источник правды: модель её не хранит, производный индекс обновит индексатор
        const sink = queues.length || sql.length;
        others = others.filter((k) => !LLM_TYPES.has(k.type) && !(sink && DERIVED_TYPES.has(k.type)));
        if (queues.length) {
          for (const [q, a] of splitByInstances(queues, amount)) push(q.id, 'write', a, p, ctx);
          handled = true;
        } else if (sql.length) {
          const shards = sql.filter((k) => k.type === 'db_shard');
          const prim = sql.filter((k) => k.type === 'db_primary');
          const targets = shards.length ? shards : prim.length ? prim : sql;
          for (const [k, a] of splitByInstances(targets, amount)) push(k.id, 'write', a, p, ctx);
          handled = true;
        } else if (caches.length && !others.length) {
          for (const [c, a] of splitByInstances(caches, amount)) push(c.id, 'write', a, p, ctx);
          handled = true;
        }
        if (others.length) { fanOut(others, 'write', amount, p, ctx); handled = true; }
      }
      if (!handled) record(cls, amount, p, ctx, 'served');
    }

    function replicate(primary, amount) {
      const linked = new Set();
      for (const e of g.out.get(primary.id)) if (g.byId.get(e.to).type === 'db_replica') linked.add(e.to);
      for (const e of g.inc.get(primary.id)) if (g.byId.get(e.from).type === 'db_replica') linked.add(e.from);
      for (const rid of linked) load.get(rid).repl += amount * g.byId.get(rid).instances;
    }

    const clients = g.nodes.filter((n) => role(n) === 'source');
    if (!clients.length) warnings.push({ code: 'no_client', message: 'нет узла client - трафику неоткуда прийти' });
    for (const c of clients) {
      push(c.id, 'read', rpsRead / clients.length, [], { record: true, cached: false });
      push(c.id, 'write', rpsWrite / clients.length, [], { record: true, cached: false });
    }
    if (pushCut) warnings.push({ code: 'too_many_paths', message: `обход прерван после ${MAX_PUSH} шагов: путей слишком много, нагрузка и p99 посчитаны частично` });
    else if (pathCount > MAX_PATHS) warnings.push({ code: 'too_many_paths', message: 'слишком много путей, p99 посчитан частично' });
    if (flags.cycleCut) warnings.push({ code: 'cycle', message: 'трафик пошёл по циклу - цикл разорван в симуляции' });
    for (const id of flags.deadEnds) warnings.push({ code: 'dead_end', message: `${g.byId.get(id).label}: трафику дальше некуда идти`, nodes: [id] });
    for (const id of flags.queueNoConsumer) warnings.push({ code: 'queue_no_consumer', message: `${g.byId.get(id).label}: у очереди нет потребителя - задачи копятся`, nodes: [id] });

    // загрузка, утилизация, задержка под нагрузкой
    const nodesOut = {};
    let bottleneck = null;
    for (const n of g.nodes) {
      const l = load.get(n.id);
      const total = l.read + l.write + l.repl;
      const cap = capacityOf(n);
      const util = cap === Infinity ? 0 : total / cap;
      const base = num(n.props.latency_ms, num(n.comp.latency_ms, 0));
      // M/M/1-подобный рост: x/(1-u), перегруз - x20
      const lat = util >= 1 ? base * 20 : base / (1 - Math.min(util, 0.95));
      let lag = null;
      if (n.type === 'db_replica') {
        const baseLag = num(n.props.lag_ms, num(n.comp.lag_ms, 50));
        lag = util >= 1 ? Infinity : baseLag / (1 - Math.min(util, 0.95));
      }
      nodesOut[n.id] = {
        id: n.id, type: n.type, label: n.label, instances: n.instances,
        rps_read: round(l.read, 1), rps_write: round(l.write, 1), rps_repl: round(l.repl, 1),
        rps: round(total, 1), capacity: cap, util: round(util, 3), latency_ms: round(lat, 1),
        overloaded: util >= 1 - 1e-9, lag_ms: lag == null ? null : (Number.isFinite(lag) ? round(lag, 1) : Infinity),
      };
      if (cap !== Infinity && total > EPS && (!bottleneck || util > nodesOut[bottleneck].util)) bottleneck = n.id;
    }

    const hopOf = (a, b) => {
      const e = g.out.get(a).find((x) => x.to === b);
      return e ? num(hop[e.protocol], 1) : 1;
    };
    const pathLatency = (nodes) => {
      let s = 0;
      for (let i = 0; i < nodes.length; i++) {
        s += nodesOut[nodes[i]].latency_ms;
        if (i > 0) s += hopOf(nodes[i - 1], nodes[i]);
      }
      return s;
    };
    const p99 = (cls, total) => {
      const list = paths.filter((x) => x.cls === cls).map((x) => ({ ...x, latency: pathLatency(x.nodes) }));
      if (!list.length || total <= EPS) return { p99_ms: null, path: [] };
      list.sort((a, b) => b.latency - a.latency);
      let acc = 0;
      for (const x of list) {
        acc += x.amount;
        if (acc >= 0.01 * total - EPS) return { p99_ms: round(x.latency, 1), path: x.nodes };
      }
      const last = list[list.length - 1];
      return { p99_ms: round(last.latency, 1), path: last.nodes };
    };
    const r = p99('read', rpsRead);
    const w = p99('write', rpsWrite);
    let maxLag = null;
    for (const n of Object.values(nodesOut)) if (n.lag_ms != null) maxLag = maxLag == null ? n.lag_ms : Math.max(maxLag, n.lag_ms);

    const edgesOut = {};
    for (const [k, v] of edgeLoad) edgesOut[k] = { read: round(v.read, 1), write: round(v.write, 1), rps: round(v.read + v.write, 1) };

    return {
      requirements: { rps_read: rpsRead, rps_write: rpsWrite, p99_ms: num(req.p99_ms, null) },
      nodes: nodesOut,
      edges: edgesOut,
      bottleneck,
      overloaded: Object.values(nodesOut).filter((n) => n.overloaded).map((n) => n.id),
      p99_read_ms: r.p99_ms,
      p99_read_path: r.path,
      p99_write_ms: w.p99_ms,
      p99_write_path: w.path,
      replica_lag_ms: maxLag,
      writes_to_replica: [...new Set(flags.writesToReplica)],
      uncached_sql_reads: [...new Set(flags.uncachedReads)],
      served: {
        read: round(paths.filter((x) => x.cls === 'read' && x.end !== 'dead_end' && x.end !== 'cycle' && x.end !== 'miss_lost').reduce((s, x) => s + x.amount, 0), 1),
        write: round(paths.filter((x) => x.cls === 'write' && x.end !== 'dead_end' && x.end !== 'cycle').reduce((s, x) => s + x.amount, 0), 1),
      },
      warnings,
    };
  }

  function typesMatch(n, t) {
    if (!t) return false;
    if (Array.isArray(t)) return t.includes(n.type);
    return n.type === t;
  }

  /** Поле правила: верхний уровень, затем params. */
  function ruleField(rule, k) {
    if (rule[k] !== undefined) return rule[k];
    return rule.params ? rule.params[k] : undefined;
  }

  function latencyParams(rule, trainer) {
    const limit = num(ruleField(rule, 'max_ms'), num(ruleField(rule, 'p99_ms'), num(trainer && trainer.requirements && trainer.requirements.p99_ms, null)));
    return { limit, path: ruleField(rule, 'path') === 'write' ? 'write' : 'read' };
  }

  /** Правило с from_turn не оценивается, пока виток тренажёра (trainer.turn, нет - 1) меньше from_turn. */
  function ruleDeferred(rule, trainer) {
    const from = num(ruleField(rule, 'from_turn'), null);
    if (from == null) return false;
    return num(trainer && trainer.turn, 1) < from;
  }

  /** Проверка одного правила. Возвращает {ok, details:[{message, nodes, edges}]} */
  function checkRule(rule, g, sim, trainer) {
    const p = rule.params || {};
    const fail = (message, extra = {}) => ({ ok: false, details: [{ message, ...extra }] });
    const okRes = { ok: true, details: [] };
    switch (rule.kind) {
      case 'requires_component': {
        const min = num(p.min, 1);
        const list = g.nodes.filter((n) => typesMatch(n, p.type));
        const count = list.reduce((s, n) => s + n.instances, 0);
        if (count >= min) return okRes;
        return fail(`нужно ${p.type} не меньше ${min}, сейчас ${count}`);
      }
      case 'no_spof': {
        const bad = [];
        for (const n of g.nodes.filter((x) => typesMatch(x, p.type))) {
          if (n.instances >= 2) continue;
          // параллельный узел того же типа с общим соседом
          const nb = new Set([...g.inc.get(n.id).map((e) => e.from), ...g.out.get(n.id).map((e) => e.to)]);
          const twin = g.nodes.some((m) => m !== n && m.type === n.type && (
            [...g.inc.get(m.id).map((e) => e.from), ...g.out.get(m.id).map((e) => e.to)].some((x) => nb.has(x)) || nb.size === 0));
          if (twin) continue;
          if (n.type === 'db_primary') {
            const hasReplica = [...g.out.get(n.id), ...g.inc.get(n.id)].some((e) => g.byId.get(e.from === n.id ? e.to : e.from).type === 'db_replica');
            if (hasReplica) continue;
          }
          bad.push(n.id);
        }
        if (!bad.length) return okRes;
        return fail(`единая точка отказа: ${bad.map((id) => g.byId.get(id).label).join(', ')}`, { nodes: bad });
      }
      case 'path': {
        const starts = g.nodes.filter((n) => typesMatch(n, p.from_type)).map((n) => n.id);
        if (!starts.length) return fail(`нет ни одного ${p.from_type}`);
        const via = p.via_type ? (n) => typesMatch(n, p.via_type) : null;
        const found = reachable(g, starts, (n) => typesMatch(n, p.to_type), via);
        if (found) return { ok: true, details: [], path: found };
        return fail(`нет пути ${p.from_type} -> ${p.via_type ? p.via_type + ' -> ' : ''}${p.to_type}`);
      }
      case 'forbid_edge': {
        const bad = g.edges.filter((e) => typesMatch(g.byId.get(e.from), p.from_type) && typesMatch(g.byId.get(e.to), p.to_type));
        if (!bad.length) return okRes;
        return fail(p.message || `ребро ${p.from_type} -> ${p.to_type} запрещено`, { edges: bad.map((e) => `${e.from}>${e.to}`), nodes: [...new Set(bad.flatMap((e) => [e.from, e.to]))] });
      }
      case 'edge_protocol': {
        const want = Array.isArray(p.protocol) ? p.protocol : [p.protocol];
        const list = g.edges.filter((e) => typesMatch(g.byId.get(e.from), p.from_type) && typesMatch(g.byId.get(e.to), p.to_type));
        const bad = list.filter((e) => !want.includes(e.protocol));
        if (!bad.length) return okRes;
        return fail(`${p.from_type} -> ${p.to_type}: ждём ${want.join(' или ')}, сейчас ${[...new Set(bad.map((e) => e.protocol))].join(', ')}`, { edges: bad.map((e) => `${e.from}>${e.to}`) });
      }
      case 'capacity': {
        const details = [];
        const maxUtil = num(p.max_util, 1);
        for (const n of Object.values(sim.nodes)) {
          if (n.capacity === Infinity || n.rps <= EPS) continue;
          if (n.util > maxUtil + 1e-9 || n.overloaded) {
            details.push({
              message: `${n.label}: ${fmt(n.rps)} rps при ёмкости ${fmt(n.capacity)} (${Math.round(n.util * 100)} %)`,
              nodes: [n.id],
            });
          }
        }
        const rq = sim.requirements;
        if (rq.rps_read > EPS && sim.served.read < rq.rps_read * 0.99) {
          details.push({ message: `чтение обслужено на ${fmt(sim.served.read)} из ${fmt(rq.rps_read)} rps - часть трафика упирается в тупик` });
        }
        if (rq.rps_write > EPS && sim.served.write < rq.rps_write * 0.99) {
          details.push({ message: `запись обслужена на ${fmt(sim.served.write)} из ${fmt(rq.rps_write)} rps - часть трафика упирается в тупик` });
        }
        return details.length ? { ok: false, details } : okRes;
      }
      case 'latency': {
        // {kind:"latency", max_ms, path?:"read"|"write", from_turn?} или старое params.p99_ms; симуляция при x1
        const lp = latencyParams(rule, trainer);
        if (lp.limit == null) return okRes;
        const got = lp.path === 'write' ? sim.p99_write_ms : sim.p99_read_ms;
        if (got == null || got <= lp.limit) return okRes;
        const what = lp.path === 'write' ? 'записи' : 'чтения';
        return fail(`p99 ${what} ${round(got)} мс при цели ${lp.limit} мс`, { nodes: lp.path === 'write' ? sim.p99_write_path : sim.p99_read_path });
      }
      case 'writes_to_primary': {
        const details = [];
        if (sim.writes_to_replica.length) {
          details.push({ message: `запись уходит в реплику: ${sim.writes_to_replica.map((id) => g.byId.get(id).label).join(', ')}`, nodes: sim.writes_to_replica });
        }
        if (sim.requirements.rps_write > EPS) {
          const persisted = g.nodes.some((n) => (n.type === 'db_primary' || n.type === 'db_shard') && (sim.nodes[n.id].rps_write > EPS));
          if (!persisted) details.push({ message: 'запись не доходит до primary' });
        }
        const rev = g.edges.filter((e) => g.byId.get(e.from).type === 'db_replica' && g.byId.get(e.to).type === 'db_primary');
        if (rev.length) details.push({ message: 'репликация идёт от primary к реплике, а не наоборот', edges: rev.map((e) => `${e.from}>${e.to}`) });
        return details.length ? { ok: false, details } : okRes;
      }
      case 'read_from_cache_first': {
        const hasCache = g.nodes.some((n) => role(n) === 'cache' && n.type !== 'cdn');
        if (!hasCache) return fail('в схеме нет кэша');
        const bad = sim.uncached_sql_reads;
        const cacheLoad = g.nodes.filter((n) => n.type === 'cache').reduce((s, n) => s + sim.nodes[n.id].rps_read, 0);
        if (!bad.length && cacheLoad > EPS) return okRes;
        if (cacheLoad <= EPS) return fail('кэш есть, но чтения в него не попадают - соедини сервис с кэшем');
        return fail(`чтение идёт в БД мимо кэша: ${bad.map((id) => g.byId.get(id).label).join(', ')}`, { nodes: bad });
      }
      default:
        return { ok: true, skipped: true, details: [{ message: `неизвестный вид правила ${rule.kind} - пропущен` }] };
    }
  }

  /** Структурные замечания: пустая схема, изолированные узлы, циклы. Не влияют на счёт, кроме пустой. */
  function structureCheck(g) {
    const warnings = [...g.errors.map((e) => ({ ...e, level: 'error' }))];
    if (!g.nodes.length) warnings.push({ code: 'empty', level: 'error', message: 'схема пустая - перетащи компоненты из палитры' });
    for (const n of g.nodes) {
      if (!g.out.get(n.id).length && !g.inc.get(n.id).length && g.nodes.length > 1) {
        warnings.push({ code: 'isolated', level: 'warn', message: `${n.label} ни с чем не соединён`, nodes: [n.id] });
      }
    }
    for (const c of findCycles(g)) {
      warnings.push({ code: 'cycle', level: 'warn', message: `цикл: ${c.map((id) => g.byId.get(id).label).join(' -> ')}`, nodes: c });
    }
    return warnings;
  }

  /**
   * Главная функция: проверка схемы по правилам тренажёра.
   * reveal - показывать ли hint (scaffolding: подсказка по запросу).
   */
  function validate(trainer, schema, catalog, opts = {}) {
    const g = normalizeSchema(schema, catalog);
    const structure = structureCheck(g);
    const sim = simulate(g, trainer && trainer.requirements, catalog);
    const rules = (trainer && trainer.rules) || [];
    const violations = [];
    const passed = [];
    const deferred = [];
    let wTotal = 0;
    let wOk = 0;
    for (const rule of rules) {
      if (ruleDeferred(rule, trainer)) {
        // не в счёте: только подсказка, что будет проверяться на следующем витке
        const res = checkRule(rule, g, sim, trainer);
        deferred.push({
          rule_id: rule.id,
          kind: rule.kind,
          from_turn: num(ruleField(rule, 'from_turn'), null),
          message: rule.message || (rule.kind === 'latency' ? `p99 ${latencyParams(rule, trainer).path === 'write' ? 'записи' : 'чтения'} не выше ${latencyParams(rule, trainer).limit} мс` : rule.kind),
          hint: rule.hint || null,
          would_pass: !res.skipped && res.ok,
          details: res.ok ? [] : res.details.map((d) => d.message),
        });
        continue;
      }
      const res = checkRule(rule, g, sim, trainer);
      if (res.skipped) { structure.push({ code: 'unknown_rule', level: 'warn', message: res.details[0].message }); continue; }
      const w = num(rule.weight, 1);
      wTotal += w;
      if (res.ok) { wOk += w; passed.push(rule.id); continue; }
      const nodes = [...new Set(res.details.flatMap((d) => d.nodes || []))];
      const edges = [...new Set(res.details.flatMap((d) => d.edges || []))];
      violations.push({
        rule_id: rule.id,
        kind: rule.kind,
        message: rule.message || res.details[0].message,
        details: res.details.map((d) => d.message),
        hint: opts.reveal === false ? undefined : rule.hint || null,
        nodes,
        edges,
      });
    }
    const empty = !g.nodes.length;
    const score = empty ? 0 : wTotal ? Math.round((100 * wOk) / wTotal) : 100;
    return {
      ok: !empty && violations.length === 0 && !structure.some((s) => s.level === 'error'),
      score,
      passed,
      violations,
      deferred,
      structure: structure.concat(sim.warnings.map((w) => ({ ...w, level: 'warn' }))),
      sim,
    };
  }

  /** Короткая сводка для сравнения «моя схема - референс». */
  function summarize(schema, catalog, requirements) {
    const g = normalizeSchema(schema, catalog);
    const sim = simulate(g, requirements, catalog);
    const types = {};
    for (const n of g.nodes) types[n.type] = (types[n.type] || 0) + n.instances;
    const b = sim.bottleneck ? sim.nodes[sim.bottleneck] : null;
    return {
      components: g.nodes.length,
      instances: g.nodes.reduce((s, n) => s + n.instances, 0),
      edges: g.edges.length,
      types,
      bottleneck: b ? { id: b.id, label: b.label, util: b.util } : null,
      p99_read_ms: sim.p99_read_ms,
      p99_write_ms: sim.p99_write_ms,
      replica_lag_ms: sim.replica_lag_ms,
      overloaded: sim.overloaded.length,
    };
  }

  function compareWithReference(trainer, schema, catalog) {
    const req = trainer && trainer.requirements;
    const mine = summarize(schema, catalog, req);
    const ref = trainer && trainer.reference ? summarize(trainer.reference, catalog, req) : null;
    if (!ref) return { mine, ref: null, missing_types: [], extra_types: [] };
    const missing = Object.keys(ref.types).filter((t) => !mine.types[t]);
    const extra = Object.keys(mine.types).filter((t) => !ref.types[t]);
    const fewer = Object.keys(ref.types).filter((t) => mine.types[t] && mine.types[t] < ref.types[t]);
    return { mine, ref, missing_types: missing, extra_types: extra, fewer_instances: fewer };
  }

  /** Экспорт схемы для разбора агентом. */
  function exportSchema(trainer, schema, result) {
    return {
      trainer_id: trainer && trainer.id,
      requirements: trainer && trainer.requirements,
      schema: {
        nodes: ((schema && schema.nodes) || []).map((n) => ({ id: n.id, type: n.type, label: n.label, instances: n.instances || 1, ...(n.props && Object.keys(n.props).length ? { props: n.props } : {}) })),
        edges: ((schema && schema.edges) || []).map((e) => ({ from: e.from, to: e.to, protocol: e.protocol })),
      },
      result: result ? {
        score: result.score,
        violations: result.violations.map((v) => ({ rule_id: v.rule_id, message: v.message, details: v.details })),
        bottleneck: result.sim.bottleneck,
        p99_read_ms: result.sim.p99_read_ms,
        p99_write_ms: result.sim.p99_write_ms,
      } : null,
    };
  }

  const api = {
    RULE_KINDS,
    normalizeSchema,
    findCycles,
    simulate,
    checkRule,
    structureCheck,
    validate,
    summarize,
    compareWithReference,
    exportSchema,
  };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.RecallSchema = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
