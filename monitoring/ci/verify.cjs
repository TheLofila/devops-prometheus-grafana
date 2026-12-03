const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const project = 'romanov-pr6-monitoring';
const prom = 'http://127.0.0.1:9090';
const grafana = 'http://127.0.0.1:3000';
const apps = ['http://127.0.0.1:18085/health','http://127.0.0.1:18085/api/items','http://127.0.0.1:8065/api/v4/system/ping'];
const jobs = ['prometheus','node','cadvisor','postgres'];
const services = ['cadvisor','grafana','node-exporter','postgres-exporter','prometheus'];
const appContainers = [
    'thelofila-romanov-practice03-app-1','thelofila-romanov-practice03-db-1',
    'romanov-pr4-mattermost-mattermost-1','romanov-pr4-mattermost-postgres-1'
];
const dashboards = ['romanov-node','romanov-docker','romanov-postgres'];
const sourceUid = 'romanov-prometheus';

function assert(ok, message) {
    if (!ok) throw new Error(message);
}

async function json(url, auth = false) {
    const headers = auth ? { Authorization: 'Basic ' +
        Buffer.from('admin:' + process.env.GRAFANA_PASSWORD).toString('base64') } : {};
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(7_500) });
    assert(response.ok, 'HTTP ' + response.status + ' on ' + new URL(url).pathname);
    return response.json();
}

function docker(...args) {
    return execFileSync('docker',args,{encoding:'utf8',timeout:15000}).trim();
}

async function query(expression, {base = prom, auth = false, time} = {}) {
    const params = new URLSearchParams({query:expression});
    if (time) params.set('time',time);
    const result = await json(base + '/api/v1/query?' + params,auth);
    assert(result.status === 'success', 'Prometheus query failed');
    return result.data.result;
}

async function waitFor(callback, timeout = 100_000) {
    const deadline = Date.now() + timeout;
    for (;;) {
        try {
            return await callback();
        } catch (error) {
            if (Date.now() >= deadline) throw error;
            await new Promise(resolve => setTimeout(resolve,3000));
        }
    }
}

async function infra() {
    docker('version','--format','{{.Server.Os}}/{{.Server.Arch}}');
    for (const net of ['thelofila-romanov-practice03_catalog_net','romanov-pr4_mattermost_network']) {
        assert(docker('network','inspect','--format','{{.Name}}',net) === net, 'External network missing');
        console.log('External network',net);
    }
    for (const url of apps) {
        const response = await fetch(url,{signal:AbortSignal.timeout(5000)});
        assert(response.ok, 'Existing service failed health check');
        if (url.endsWith('system/ping')) assert((await response.json()).status === 'OK','Mattermost ping failed');
        if (url.endsWith('/api/items')) assert(Array.isArray(await response.json()),'Catalog did not return an item array');
        console.log('HTTP',response.status,url);
    }
}

async function targets() {
    const value = (await json(prom + '/api/v1/targets')).data.activeTargets;
    assert(value.length === jobs.length && jobs.every(job => value.some(t => t.labels.job === job && t.health === 'up')),
        'Waiting for all four required jobs to be UP');
    for (const target of value) console.log(target.labels.job,target.health,target.scrapeUrl);
    const live = await query('up');
    assert(jobs.every(job => live.some(m => m.metric.job === job && Number(m.value[1]) === 1)),'up query did not match targets');
}

async function pgAndSamples() {
    const database = await query('pg_up{job="postgres"}');
    assert(database.length === 1 && Number(database[0].value[1]) === 1,'PostgreSQL connection metric is not 1');
    const series = await query('container_memory_working_set_bytes{job="cadvisor",name!=""}');
    const cpu = await query('container_cpu_usage_seconds_total{job="cadvisor",name!=""}');
    const names = series.map(s => s.metric.name.replace(/^\//,''));
    assert(appContainers.every(name => names.includes(name) && cpu.some(m => m.metric.name.replace(/^\//,'') === name)),
        'cAdvisor has not collected CPU and memory for both existing projects');
    const expressions = [
        'node_cpu_seconds_total{job="node",mode="idle"}',
        'node_memory_MemTotal_bytes{job="node"}',
        'node_filesystem_size_bytes{job="node",mountpoint="/mnt/docker-desktop-disk",fstype!="rootfs"}',
        'node_network_receive_bytes_total{job="node",device!="lo"}',
        'pg_stat_database_numbackends{job="postgres",datname="catalogdb"}',
        'pg_stat_database_xact_commit{job="postgres",datname="catalogdb"}'
    ];
    for (const expr of expressions) {
        const samples = await query(expr);
        assert(samples.length && samples.some(s => Number.isFinite(Number(s.value[1]))),'No data: ' + expr);
        console.log(expr, 'samples=' + samples.length, 'value=' + samples[0].value[1]);
    }
    console.log('pg_up=1; CPU and memory:',appContainers.join(', '));
}

async function checkGrafana() {
    assert(process.env.GRAFANA_PASSWORD,'Grafana password is missing');
    const health = await json(grafana+'/api/health');
    assert(health.database === 'ok','Grafana database unavailable');
    const sources = await json(grafana+'/api/datasources',true);
    assert(sources.length === 1 && sources[0].uid === sourceUid && sources[0].isDefault
        && sources[0].url === 'http://prometheus:9090','Prometheus datasource mismatch');
    const ds = await json(grafana+'/api/datasources/uid/'+sourceUid+'/health',true);
    assert(ds.status === 'OK','Grafana datasource health failed');
    const throughGrafana = await query('up', {base: grafana + '/api/datasources/proxy/uid/'+sourceUid,auth:true});
    assert(throughGrafana.filter(metric => Number(metric.value[1]) === 1).length === 4,'Grafana cannot query all four active jobs');
    console.log('Grafana',health.version,'database ok, provisioned Prometheus datasource returned 4 UP series');
}

async function checkDashboards() {
    const list = await json(grafana+'/api/search?type=dash-db',true);
    assert(list.length === dashboards.length && dashboards.every(uid => list.filter(x => x.uid === uid).length === 1),
        'Expected exactly 3 dashboards, with unique UIDs');
    for (const db of list) {
        const result = await json(grafana+'/api/dashboards/uid/'+db.uid,true);
        assert(result.meta.provisioned && result.dashboard.panels.length > 0,'Dashboard is not provisioned');
        console.log(db.uid, db.title, 'panels=' + result.dashboard.panels.length);
    }
    const rules = await json(grafana+'/api/v1/provisioning/alert-rules',true);
    assert(rules.length === 2 && rules.some(rule => rule.uid === 'romanov-target-down') &&
        rules.some(rule => rule.uid === 'romanov-postgres-down'),'Grafana availability rule groups incomplete');
    const promRules = (await json(prom+'/api/v1/rules')).data.groups.flatMap(group => group.rules);
    assert(promRules.length === 6 && promRules.every(rule => rule.health === 'ok'),'Prometheus rules not ready');
    console.log('Provisioned Grafana rules:',rules.map(r=>r.title).join(', '));
}

async function snapshot(before) {
    const boxes = docker('ps','--filter','label=com.docker.compose.project='+project,
        '--format','{{.Label "com.docker.compose.service"}} {{.ID}}');
    const ids = Object.fromEntries(boxes.split('\n').filter(Boolean).map(line => line.trim().split(' ')));
    const volumes = docker('volume','ls','--filter','label=com.docker.compose.project='+project,'--format','{{.Name}}')
        .split('\n').filter(Boolean).sort();
    const captured = (Date.now()/1000).toFixed(3);
    const sampledAt = before ? captured : null;
    fs.mkdirSync('artifacts',{recursive:true});
    if (before) {
        let series = null;
        if (ids.prometheus) series = await query('pg_up{job="postgres"}',{time:sampledAt});
        fs.writeFileSync('artifacts/before.json',JSON.stringify({ids,volumes,sampledAt,series},null,2));
        if (ids.prometheus) console.log('Existing project inventory and historical sample captured');
        return;
    }
    assert(Object.keys(ids).length === services.length && services.every(s => ids[s]),'Unexpected running services');
    const previous = JSON.parse(fs.readFileSync('artifacts/before.json','utf8'));
    let sampleRetained = null;
    if (previous.series?.length) {
        const historical = await query('pg_up{job="postgres"}',{time:previous.sampledAt});
        sampleRetained = JSON.stringify(historical) === JSON.stringify(previous.series);
        assert(sampleRetained,'Historical Prometheus sample changed');
    }
    const reused = services.filter(service => ids[service] === previous.ids[service]);
    const volumesRetained = previous.volumes.every(vol => volumes.includes(vol));
    assert(volumesRetained,'Persistent volume changed');
    const result = {ids, volumes, previous:previous.ids, volumesRetained, sampleRetained, reused};
    fs.writeFileSync('artifacts/monitoring-verification.json',JSON.stringify(result,null,2));
    console.log('Reused containers:',reused.join(', ') || 'initial deployment');
    console.log('Historical Prometheus sample retained:',sampleRetained);
    console.log('Persistent volumes:',volumes.join(', '));
}

async function summary() {
    const {reused,sampleRetained} = JSON.parse(fs.readFileSync('artifacts/monitoring-verification.json','utf8'));
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
        '## Monitoring deployment\n\nFour required jobs UP, PostgreSQL connection OK, both application stacks visible in cAdvisor. Grafana healthy with three provisioned dashboards and two alert rules.\n\n' +
        'Reused containers: ' + reused.length + '/5. Historical sample retained: ' + sampleRetained + '.\n');
}

function deploymentSource() {
    const target = process.env.MONITORING_DEPLOY_ROOT;
    assert(target && path.isAbsolute(target), 'Deployment requires the stable absolute checkout path');
    const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
    assert(git('rev-parse','HEAD') === git('-C',target,'rev-parse','HEAD'), 'Commit mismatch in stable checkout');
    for (const file of git('ls-files','--','monitoring').split(/\r?\n/)) {
        const original = fs.readFileSync(file);
        assert(original.equals(fs.readFileSync(path.join(target,file))), 'Deployment file mismatch: '+file);
    }
    assert(!git('-C',target,'status','--porcelain','--','monitoring'), 'Unexpected files in stable monitoring tree');
    console.log('Stable deployment bind mounts match the trusted checkout');
}
const actions = {infra, 'deployment-source':deploymentSource, targets:()=>waitFor(targets), pg:()=>waitFor(pgAndSamples),
    grafana:()=>waitFor(checkGrafana), dashboards:()=>waitFor(checkDashboards),
    before:()=>snapshot(true), after:()=>snapshot(false), summary};
Promise.resolve().then(() => {
    const action = actions[process.argv[2]];
    assert(action,'Unknown verification step');
    return action();
}).catch(error => { console.error(error.message); process.exitCode = 1; });
