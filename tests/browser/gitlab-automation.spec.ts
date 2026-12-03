import { test,expect } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { AutomationRule,AutomationRun,GitlabSettings,GitlabSyncPreview,GitlabSyncResult,Issue,WorkspaceSnapshot } from '../../shared/types';
import { issueProperties, issuePropertyButton, waitIssueSaved } from './issue-detail-helpers';

test('자동화 미리보기는 업무를 유지하고 명시적으로 활성화한 규칙은 인증된 새 MR 이벤트를 적용한다',async({page,request})=>{
  const initial=await(await request.get('/api/workspace')).json() as WorkspaceSnapshot,project=initial.projects[0];
  let calls=0,ruleId='';const mock=createServer((_req,res)=>{calls++;res.writeHead(404);res.end();});mock.listen(0,'127.0.0.1');await once(mock,'listening');
  const base=`http://127.0.0.1:${(mock.address() as {port:number}).port}`,secret='synthetic-browser-automation-secret';
  const original=await(await request.get('/api/integrations/gitlab')).json() as GitlabSettings;expect(original.baseUrl).toBe('');
  const issue=await(await request.post('/api/issues',{data:{projectId:project.id,title:`MR 자동화 검증 ${Date.now()}`}})).json() as Issue;
  try{
    expect((await request.patch('/api/integrations/gitlab',{data:{expectedVersion:original.version,baseUrl:base,projectIds:[42],webhookSecret:secret}})).ok()).toBeTruthy();
    await page.goto(`/#/${project.id}/development`);const settings=page.getByRole('region',{name:'GitLab 상태 자동화 설정',exact:true});
    await settings.getByRole('button',{name:'규칙 만들기',exact:true}).click();const editor=settings.getByRole('region',{name:'자동화 규칙 편집',exact:true});
    const name=`MR 병합 완료 ${Date.now()}`;await editor.getByLabel('자동화 규칙 이름',{exact:true}).fill(name);await editor.getByLabel('자동화 브랜치 패턴',{exact:true}).fill('feature/*');
    await editor.getByLabel('자동화 저장소 42',{exact:true}).check();await editor.getByLabel('자동화 출발 상태 할 일',{exact:true}).check();await editor.getByLabel('자동화 도착 상태',{exact:true}).selectOption('done');await editor.getByLabel('자동화 실행 작업자',{exact:true}).selectOption(initial.users[1].id);
    await editor.getByLabel('미리보기 브랜치',{exact:true}).fill(`feature/${issue.key}`);await editor.getByLabel(`${issue.key} 자동화 미리보기 선택`,{exact:true}).check();await editor.getByRole('button',{name:'변경 없이 미리보기',exact:true}).click();
    await expect(editor.locator('.automation-preview-outcome')).toContainText('변경 예정');let snapshot=await(await request.get('/api/workspace')).json() as WorkspaceSnapshot;expect(snapshot.issues.find(value=>value.id===issue.id)?.status).toBe('todo');expect(await(await request.get('/api/automation-runs')).json()).toHaveLength(0);
    const created=page.waitForResponse(response=>response.url().endsWith('/api/automation-rules')&&response.request().method()==='POST');await editor.getByRole('button',{name:'규칙 저장',exact:true}).click();const rule=await(await created).json() as AutomationRule;ruleId=rule.id;expect(rule.enabled).toBe(false);
    await expect(editor.getByLabel('자동화 규칙 활성화',{exact:true})).toBeEnabled();await editor.getByLabel('자동화 규칙 활성화',{exact:true}).check();const enabled=page.waitForResponse(response=>response.url().endsWith(`/api/automation-rules/${ruleId}`)&&response.request().method()==='PATCH');await editor.getByRole('button',{name:'규칙 저장',exact:true}).click();expect((await(await enabled).json() as AutomationRule).enabled).toBe(true);await expect(editor.getByRole('button',{name:'규칙 저장',exact:true})).toBeDisabled();
    const body={object_kind:'merge_request',project:{id:42},object_attributes:{id:773,iid:773,action:'merge',state:'merged',title:`${issue.key} synthetic MR`,source_branch:`feature/${issue.key}`,url:`${base}/-/merge_requests/773`,updated_at:new Date().toISOString()}};
    const eventId=randomUUID(),headers={'X-Gitlab-Token':secret,'webhook-id':eventId};const hook=await request.post('/api/integrations/gitlab/webhook',{data:body,headers});expect(hook.ok()).toBeTruthy();
    await settings.getByRole('button',{name:'자동화 설정 새로고침',exact:true}).click();const log=settings.getByRole('region',{name:'자동화 실행 기록',exact:true});await expect(log.locator('tbody tr').filter({hasText:issue.key})).toContainText('변경됨');snapshot=await(await request.get('/api/workspace')).json() as WorkspaceSnapshot;const changed=snapshot.issues.find(value=>value.id===issue.id)!;expect(changed.status).toBe('done');expect(changed.version).toBe(issue.version+1);expect(snapshot.activities.filter(activity=>activity.resourceId===issue.id).at(-1)?.actorId).toBe(initial.users[1].id);
    expect((await(await request.post('/api/integrations/gitlab/webhook',{data:body,headers})).json()).duplicate).toBe(true);expect(await(await request.get('/api/automation-runs')).json()).toHaveLength(1);expect(calls).toBe(0);
    await editor.getByRole('button',{name:'자동화 규칙 편집 닫기',exact:true}).click();const toast=page.getByRole('button',{name:'알림 닫기',exact:true});if(await toast.isVisible())await toast.click();mkdirSync('docs/screenshots',{recursive:true});await page.screenshot({path:'docs/screenshots/gitlab-automation.png',fullPage:true});
  }finally{
    if(ruleId){const rules=await(await request.get('/api/automation-rules')).json() as AutomationRule[],current=rules.find(rule=>rule.id===ruleId);if(current)await request.delete(`/api/automation-rules/${ruleId}?expectedVersion=${current.version}`);}
    await request.delete(`/api/issues/${issue.id}`);const current=await(await request.get('/api/integrations/gitlab')).json() as GitlabSettings;await request.patch('/api/integrations/gitlab',{data:{expectedVersion:current.version,baseUrl:'',projectIds:[],webhookSecret:'',signingToken:'',token:''}});await new Promise<void>(resolve=>mock.close(()=>resolve()));
  }
});

test('360px MR 자동화에서 소스와 대상 브랜치를 따로 시험하고 배포 브랜치 병합만 적용한다', async ({ page, request }) => {
  const settingsPath = '/api/integrations/gitlab';
  const rulesPath = '/api/automation-rules';
  const workspace = async () => await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const connection = async () => await (await request.get(settingsPath)).json() as GitlabSettings;
  const project = (await workspace()).projects[0];
  const initial = await connection();
  expect(initial.baseUrl).toBe('');
  const secret = `synthetic-mr-target-${randomUUID()}`;
  const mock = createServer((_incoming, response) => {
    remoteReads++;
    response.writeHead(503).end();
  });
  let remoteReads = 0;
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const baseUrl = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
  const remoteProject = `${baseUrl}/team/app`;
  let issue: Issue | undefined;
  let rule: AutomationRule | undefined;
  try {
    const createdIssue = await request.post('/api/issues', { data: { projectId: project.id, title: `배포 MR 검증 ${randomUUID()}` } });
    expect(createdIssue.status()).toBe(201);
    const ticket = await createdIssue.json() as Issue;
    issue = ticket;
    const configured = await request.patch(settingsPath, { data: {
      expectedVersion: initial.version, baseUrl, projectIds: [42], webhookSecret: secret,
    } });
    expect(configured.ok(), await configured.text()).toBe(true);
    const settings = page.getByRole('region', { name: 'GitLab 상태 자동화 설정', exact: true });
    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/development`);
    await settings.getByRole('button', { name: '규칙 만들기', exact: true }).click();
    const editor = settings.getByRole('region', { name: '자동화 규칙 편집', exact: true });
    const name = `배포 브랜치 병합 완료 ${ticket.key}`;
    const targetPattern = editor.getByLabel('자동화 대상 브랜치 패턴', { exact: true });
    const sampleTarget = editor.getByLabel('표본 대상 브랜치', { exact: true });
    const sourceBranch = `feature/${ticket.key}`;
    await editor.getByLabel('자동화 규칙 이름', { exact: true }).fill(name);
    await editor.getByLabel('자동화 브랜치 패턴', { exact: true }).fill('feature/*');
    await targetPattern.fill('release/*');
    await editor.getByLabel('자동화 저장소 42', { exact: true }).check();
    await editor.getByLabel('자동화 출발 상태 할 일', { exact: true }).check();
    await editor.getByLabel('자동화 도착 상태', { exact: true }).selectOption('done');
    await editor.getByLabel('미리보기 브랜치', { exact: true }).fill(sourceBranch);
    await editor.getByLabel(`${ticket.key} 자동화 미리보기 선택`, { exact: true }).check();
    const preview = editor.getByRole('button', { name: '변경 없이 미리보기', exact: true });
    const outcome = editor.locator('.automation-preview-outcome');
    await preview.click();
    await expect(outcome).toContainText('MR의 대상 브랜치를 확인할 수 없습니다.');
    await sampleTarget.fill('develop');
    await preview.click();
    await expect(outcome).toContainText('대상 브랜치 패턴이 일치하지 않습니다.');
    await sampleTarget.fill('release/2026');
    await preview.click();
    await expect(outcome).toContainText('변경 예정');
    expect((await workspace()).issues.find(value => value.id === ticket.id)).toEqual(ticket);
    const saveRule = editor.getByRole('button', { name: '규칙 저장', exact: true });
    const created = page.waitForResponse(response => new URL(response.url()).pathname === rulesPath && response.request().method() === 'POST');
    await saveRule.click();
    const saved = await created;
    expect(saved.status(), await saved.text()).toBe(201);
    rule = await saved.json() as AutomationRule;
    expect(rule).toMatchObject({ enabled: false, branchPattern: 'feature/*', targetBranchPattern: 'release/*' });
    const rulePath = `${rulesPath}/${rule.id}`;
    const ruleUpdate = () => page.waitForResponse(response => new URL(response.url()).pathname === rulePath && response.request().method() === 'PATCH');
    await editor.getByLabel('자동화 규칙 활성화', { exact: true }).check();
    const enabling = ruleUpdate();
    await saveRule.click();
    expect(await (await enabling).json()).toMatchObject({ enabled: true, targetBranchPattern: 'release/*' });
    await expect(saveRule).toBeDisabled();

    async function merge(id: number, targetBranch: string) {
      const response = await request.post(`${settingsPath}/webhook`, {
        headers: { 'X-Gitlab-Event': 'Merge Request Hook', 'X-Gitlab-Token': secret, 'webhook-id': randomUUID() },
        data: { object_kind: 'merge_request', project: { id: 42, web_url: remoteProject }, object_attributes: {
          id, iid: id, action: 'merge', state: 'merged', title: `${ticket.key} 합성 MR`, source_branch: sourceBranch,
          target_project_id: 42, target_branch: targetBranch, url: `${remoteProject}/-/merge_requests/${id}`, updated_at: new Date().toISOString(),
        } },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }
    await merge(9191, 'develop');
    expect((await workspace()).issues.find(value => value.id === ticket.id)).toEqual(ticket);
    await merge(9192, 'release/2026');
    expect((await workspace()).issues.find(value => value.id === ticket.id)).toMatchObject({ status: 'done', version: ticket.version + 1 });
    await settings.getByRole('button', { name: '자동화 설정 새로고침', exact: true }).click();
    const history = settings.getByRole('region', { name: '자동화 실행 기록', exact: true });
    const development = history.getByRole('row').filter({ hasText: '대상 브랜치 develop' });
    const release = history.getByRole('row').filter({ hasText: '대상 브랜치 release/2026' });
    await expect(development).toContainText('대상 브랜치 패턴이 일치하지 않습니다.');
    await expect(release).toContainText('변경됨');
    expect(remoteReads).toBe(0);

    await targetPattern.fill('');
    const clearing = ruleUpdate();
    await saveRule.click();
    const cleared = await clearing;
    expect(cleared.request().postDataJSON()).toMatchObject({ targetBranchPattern: null });
    expect(cleared.status(), await cleared.text()).toBe(200);
    expect(await cleared.json()).not.toHaveProperty('targetBranchPattern');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  } finally {
    try {
      if (rule) {
        const current = ((await (await request.get(rulesPath)).json()) as AutomationRule[]).find(item => item.id === rule?.id);
        if (current) await request.delete(`${rulesPath}/${current.id}?expectedVersion=${current.version}`);
      }
      if (issue) {
        const deleted = await request.delete(`/api/issues/${issue.id}`);
        if (deleted.ok()) await request.delete(`/api/trash/${(await deleted.json() as { trashEntryId: string }).trashEntryId}`);
      }
      const current = await connection();
      if (current.baseUrl === baseUrl) await request.patch(settingsPath, { data: {
        expectedVersion: current.version, baseUrl: '', projectIds: [], webhookSecret: '', signingToken: '', token: '',
      } });
    } finally {
      mock.closeAllConnections();
      await new Promise<void>((resolve, reject) => mock.close(error => error ? reject(error) : resolve()));
    }
  }
});

test('저장 전 GitLab 연결을 확인하고 접근 가능한 저장소를 동기화한 뒤 실패한 저장소만 다시 조회한다',async({page,request})=>{
  const workspace = async () => await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const before = await workspace();
  const project = before.projects[0];
  const created = await request.post('/api/issues',{data:{projectId:project.id,title:`GitLab 연결 검증 ${randomUUID()}`}});
  expect(created.status()).toBe(201);
  const issue = await created.json() as Issue;
  const settings = async () => await (await request.get('/api/integrations/gitlab')).json() as GitlabSettings;
  const original = await settings();
  expect(original.baseUrl).toBe('');
  const token = `synthetic-browser-read-${randomUUID()}`;
  const received: { method:string|undefined; token:string|string[]|undefined; path:string }[] = [];
  const at = new Date(Date.now()-5_000).toISOString();
  const head = 'a'.repeat(40), previousHead = 'b'.repeat(40);
  let denied = true;
  const mock = createServer((req,res) => {
    const path = req.url ?? '';
    const repositoryId = Number(/\/projects\/(\d+)\//u.exec(path)?.[1]);
    const repositoryUrl = `${url}/team/project-${repositoryId}`;
    const firstPipelineId = repositoryId === 42 ? 801 : 811;
    received.push({method:req.method,token:req.headers['private-token'],path});
    res.setHeader('Content-Type','application/json');
    if (denied && repositoryId === 99) {
      res.statusCode = 404;
      res.end(JSON.stringify({message:'synthetic access denial'}));
    } else if (path.includes('/merge_requests?')) {
      res.end(JSON.stringify([{ id: repositoryId === 42 ? 701 : 711, iid: 1, title: `${issue.key} MR 연결`, source_branch: 'feature/reused',
        project_id: repositoryId, source_project_id: repositoryId, target_project_id: repositoryId,
        sha: head, state: 'opened', updated_at: at, web_url: `${repositoryUrl}/-/merge_requests/1` }]));
    } else {
      res.end(JSON.stringify([
        { id: firstPipelineId, project_id: repositoryId, ref: 'feature/reused', sha: head, status: 'success', updated_at: at,
          web_url: `${repositoryUrl}/-/pipelines/${firstPipelineId}` },
        { id: firstPipelineId + 1, project_id: repositoryId, ref: 'feature/reused', sha: previousHead, status: 'failed', updated_at: at,
          web_url: `${repositoryUrl}/-/pipelines/${firstPipelineId + 1}` },
      ]));
    }
  });
  mock.listen(0,'127.0.0.1');
  await once(mock,'listening');
  const url = `http://127.0.0.1:${(mock.address() as {port:number}).port}`;
  try {
    await page.setViewportSize({width:360,height:820});
    await page.goto(`/#/${project.id}/development`);
    const address = page.getByLabel('GitLab 주소',{exact:true});
    const ids = page.getByLabel(/GitLab 프로젝트 ID/);
    const privateToken = page.getByLabel(/읽기 API 토큰/);
    await address.fill(url);
    await ids.fill('42, 99');
    await privateToken.fill(token);
    await page.getByLabel('웹훅 Secret Token',{exact:true}).fill('synthetic-inbound-only');
    expect(received).toHaveLength(0);
    const checked = page.waitForResponse(response=>new URL(response.url()).pathname==='/api/integrations/gitlab/sync-preview');
    await page.getByRole('button',{name:'연결 미리보기',exact:true}).click();
    const response = await checked;
    expect(response.ok(),await response.text()).toBeTruthy();
    const postData = response.request().postDataJSON() as Record<string,unknown>;
    expect(postData).not.toHaveProperty('webhookSecret');
    expect(postData).not.toHaveProperty('signingToken');
    const preview = await response.json() as GitlabSyncPreview;
    expect(preview.counts.create).toBe(2);
    const result = page.getByRole('region',{name:'GitLab 연결 미리보기',exact:true});
    await expect(result.getByRole('region',{name:'저장소 42',exact:true})).toContainText('조회 가능');
    await expect(result.getByRole('region',{name:'저장소 99',exact:true})).toContainText('조회 실패');
    const candidates = result.getByRole('region',{name:'티켓 연결 후보',exact:true});
    await expect(candidates).toContainText(`${issue.key} MR 연결`);
    await expect(candidates.getByRole('button',{name:`업무 ${issue.key} 열기`,exact:true})).toHaveCount(2);
    expect(await settings()).toEqual(original);
    expect((await workspace()).gitlabLinks.filter(link=>link.issueId===issue.id)).toHaveLength(0);
    expect(received.every(value=>value.method==='GET' && value.token===token)).toBeTruthy();

    await candidates.getByRole('button',{name:`업무 ${issue.key} 열기`,exact:true}).first().click();
    const issueDetails = page.getByRole('dialog', { name: issue.title, exact: true });
    await expect(issueDetails).toBeVisible();
    await issueDetails.getByRole('button', { name: '업무 상세 닫기', exact: true }).click();
    await expect(issueDetails).toHaveCount(0);
    await expect(result).toBeVisible();
    await expect(address).toHaveValue(url);
    await expect(privateToken).toHaveValue(token);
    await ids.fill('42,99');
    await expect(ids).toHaveValue('42,99');
    await expect(result).toHaveCount(0);
    const saved = page.waitForResponse(value=>new URL(value.url()).pathname==='/api/integrations/gitlab' && value.request().method()==='PATCH');
    await page.getByRole('button',{name:'연결 설정 저장',exact:true}).click();
    const savedResponse = await saved;
    expect(savedResponse.ok()).toBeTruthy();
    const stored = await savedResponse.json() as GitlabSettings;
    expect(stored.projectIds).toEqual([42, 99]);
    const synced = page.waitForResponse(value=>new URL(value.url()).pathname==='/api/integrations/gitlab/sync');
    await page.getByRole('button',{name:'지금 동기화',exact:true}).click();
    const applied = await synced;
    expect(applied.ok(),await applied.text()).toBeTruthy();
    expect(await applied.json() as GitlabSyncResult).toMatchObject({scanned:3,linked:2,partial:true});
    const snapshot = await workspace();
    expect(snapshot.gitlabLinks.filter(link=>link.issueId===issue.id).map(link=>link.kind).sort()).toEqual(['merge_request','pipeline']);
    expect(snapshot.gitlabLinks.some(link=>link.issueId===issue.id && link.iid===802)).toBe(false);
    expect(snapshot.issues.find(item=>item.id===issue.id)).toMatchObject({status:issue.status,version:issue.version});

    const report = page.getByRole('region',{name:'GitLab 동기화 결과',exact:true});
    await expect(report.getByRole('region',{name:'저장소 42',exact:true})).toContainText('신규 연결 2개');
    await expect(report.getByRole('region',{name:'저장소 99',exact:true})).toContainText('GitLab HTTP 404 응답');
    await expect(report.getByRole('region',{name:'저장소 99',exact:true})).toContainText('저장소 ID와 읽기 API 토큰의 접근 권한을 확인하세요.');
    const retryButton = report.getByRole('button',{name:'실패한 저장소 다시 시도'});
    const nextSync = () => page.waitForResponse(value=>new URL(value.url()).pathname==='/api/integrations/gitlab/sync');
    received.length = 0;
    const rejected = nextSync();
    await retryButton.click();
    expect((await rejected).status()).toBe(502);
    expect(received.map(value=>value.path)).toEqual([expect.stringContaining('/projects/99/')]);
    await expect(report.getByRole('region',{name:'저장소 42',exact:true})).toContainText('신규 연결 2개');

    denied = false;
    received.length = 0;
    const retried = nextSync();
    await retryButton.click();
    const recovered = await retried;
    expect(recovered.ok()).toBeTruthy();
    expect(recovered.request().postDataJSON()).toEqual({expectedVersion:stored.version,repositoryIds:[99]});
    expect(received.map(value=>value.path)).toEqual([expect.stringContaining('/projects/99/'),expect.stringContaining('/projects/99/')]);
    await expect(report.getByRole('status')).toContainText('저장소 2곳 동기화 완료');
    await expect(retryButton).toHaveCount(0);
    const combined = (await workspace()).gitlabLinks.filter(link=>link.issueId===issue.id);
    expect(combined.map(link=>link.projectId).sort()).toEqual([42,42,99,99]);
  } finally {
    try {
      const current = await settings();
      if(current.baseUrl) expect((await request.patch('/api/integrations/gitlab',{data:{expectedVersion:current.version,baseUrl:'',projectIds:[],token:'',webhookSecret:'',signingToken:''}})).ok()).toBeTruthy();
      await request.delete(`/api/issues/${issue.id}`);
    } finally {
      await new Promise<void>(resolve=>mock.close(()=>resolve()));
    }
  }
});

test('360px 티켓에서 MR 전에 GitLab 브랜치와 커밋을 확인하고 브랜치 삭제 뒤에도 커밋 링크를 유지한다', async ({ page, request }) => {
  const workspace = async () => (await (await request.get('/api/workspace')).json()) as WorkspaceSnapshot;
  const settings = async () => (await (await request.get('/api/integrations/gitlab')).json()) as GitlabSettings;
  const project = (await workspace()).projects[0];
  const original = await settings();
  expect(original.baseUrl).toBe('');
  const created = await request.post('/api/issues', { data: { projectId: project.id, title: `푸시 연결 검증 ${randomUUID()}` } });
  expect(created.status()).toBe(201);
  const issue = await created.json() as Issue;
  const secret = `synthetic-push-${randomUUID()}`;
  const baseUrl = 'https://git.example.test/forge';
  const projectUrl = `${baseUrl}/team/engine`;
  const branch = `feature/${issue.key}-integration`;
  const zero = '0'.repeat(40);
  const initialHead = 'a'.repeat(40);
  const pushedHead = 'b'.repeat(40);
  const commitTitle = 'Improve first-run status panel';
  const branchUrl = `${projectUrl}/-/tree/${encodeURIComponent(branch)}`;
  const commitUrl = `${projectUrl}/-/commit/${pushedHead}`;
  const externalRequests: string[] = [];
  page.on('request', item => { if (new URL(item.url()).hostname === 'git.example.test') externalRequests.push(item.url()); });
  const push = async (before: string, after: string, commits: Record<string, string>[] = []) => {
    const response = await request.post('/api/integrations/gitlab/webhook', {
      headers: { 'X-Gitlab-Token': secret, 'X-Gitlab-Event': 'Push Hook', 'webhook-id': randomUUID() },
      data: { object_kind: 'push', project_id: 42, ref: `refs/heads/${branch}`, before, after,
        checkout_sha: after === zero ? null : after, commits, total_commits_count: commits.length,
        project: { id: 42, web_url: projectUrl, path_with_namespace: 'team/engine' } },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
  };
  try {
    const configured = await request.patch('/api/integrations/gitlab', { data: { expectedVersion: original.version, baseUrl, projectIds: [42], webhookSecret: secret } });
    expect(configured.ok(), await configured.text()).toBeTruthy();
    await push(zero, initialHead);
    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/issues?issue=${issue.id}`);
    const dialog = page.getByRole('dialog');
    const gitlab = dialog.getByRole('region', { name: 'GitLab', exact: true });
    const branches = gitlab.getByRole('region', { name: '브랜치', exact: true });
    const commits = gitlab.getByRole('region', { name: '커밋', exact: true });
    const refresh = gitlab.getByRole('button', { name: 'GitLab 활동 새로고침', exact: true });
    await expect(branches).toBeVisible({ timeout: 24_000 });
    await expect(branches.locator('[data-gitlab-kind="branch"]')).toHaveAttribute('data-gitlab-state', 'active');
    await expect(branches.getByRole('link', { name: new RegExp(issue.key) })).toHaveAttribute('href', `${branchUrl}?ref_type=heads`);
    await expect(branches.locator('code')).toHaveText(initialHead.slice(0, 8));
    await expect(commits).toHaveCount(0);
    await expect(gitlab.getByRole('region', { name: 'MR', exact: true })).toHaveCount(0);
    const bounds = await gitlab.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(361);

    const draft = dialog.getByRole('textbox', { name: '제목', exact: true });
    // The title saves on its own now; a GitLab refresh after that save keeps the edited title.
    const unsavedTitle = `${issue.title} 작성 중`;
    await draft.fill(unsavedTitle);
    await waitIssueSaved(dialog);
    await push(initialHead, pushedHead, [{ id: pushedHead, title: commitTitle, message: commitTitle, url: commitUrl }]);
    await refresh.click();
    await expect(branches.locator('code')).toHaveText(pushedHead.slice(0, 8));
    await expect(commits.getByRole('link', { name: new RegExp(commitTitle) })).toHaveAttribute('href', commitUrl);
    await expect(commits.locator('code')).toHaveText(pushedHead.slice(0, 8));
    await expect(commits).toContainText(branch);
    await expect(commits).not.toContainText('#0');
    await expect(draft).toHaveValue(unsavedTitle);

    await push(pushedHead, zero);
    await refresh.click();
    await expect(branches.locator('[data-gitlab-kind="branch"]')).toHaveAttribute('data-gitlab-state', 'deleted');
    await expect(branches).toContainText('삭제됨');
    await expect(branches.getByRole('link')).toHaveCount(0);
    await expect(commits.getByRole('link', { name: new RegExp(commitTitle) })).toHaveAttribute('href', commitUrl);
    await expect(gitlab.getByRole('region', { name: 'MR', exact: true })).toHaveCount(0);
    const saved = await workspace();
    expect(saved.issues.find(value => value.id === issue.id)).toMatchObject({ title: unsavedTitle, version: issue.version + 1, status: issue.status });
    expect(externalRequests).toEqual([]);

    await page.goto(`/#/${project.id}/development`);
    const activity = page.getByRole('region', { name: '연결된 개발 활동', exact: true });
    await expect(activity.getByRole('region', { name: '브랜치', exact: true })).toContainText('삭제됨');
    await expect(activity.getByRole('region', { name: '커밋', exact: true }).getByRole('link', { name: new RegExp(commitTitle) })).toHaveAttribute('href', commitUrl);
  } finally {
    await request.delete(`/api/issues/${issue.id}`);
    const current = await settings();
    if (current.baseUrl === baseUrl) {
      const cleared = await request.patch('/api/integrations/gitlab', { data: { expectedVersion: current.version, baseUrl: '', projectIds: [], token: '', webhookSecret: '', signingToken: '' } });
      expect(cleared.ok(), await cleared.text()).toBeTruthy();
    }
  }
});

test('360px에서 기존 GitLab 이력을 선택해 브랜치와 커밋을 미리 보고 업무에 연결한다', async ({ page, request }) => {
  const workspace = async () => (await (await request.get('/api/workspace')).json()) as WorkspaceSnapshot;
  const settings = async () => (await (await request.get('/api/integrations/gitlab')).json()) as GitlabSettings;
  const { projects: [project] } = await workspace();
  const original = await settings();
  expect(original.baseUrl).toBe('');
  const created = await request.post('/api/issues', { data: { projectId: project.id, title: `기존 개발 이력 ${randomUUID()}` } });
  expect(created.status()).toBe(201);
  const issue = await created.json() as Issue;
  const token = `synthetic-history-read-${randomUUID()}`;
  const branch = `feature/${issue.key}-initial`;
  const head = 'c'.repeat(40);
  const title = 'Previous implementation';
  const at = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const reads: { path: string; method?: string; token?: string | string[] }[] = [];
  let commitsUnavailable = true;
  const mock = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    reads.push({ path, method: req.method, token: req.headers['private-token'] });
    res.setHeader('Content-Type', 'application/json');
    const apiPath = '/forge/api/v4/projects/42';
    const commit = { id: head, title, message: `${title}\n\nRelated ${issue.key}`, committed_date: at, web_url: commitUrl };
    if (path === apiPath) res.end(JSON.stringify({ id: 42, web_url: projectUrl, default_branch: 'main' }));
    else if (path === `${apiPath}/repository/branches`) res.end(JSON.stringify([{ name: branch, web_url: branchUrl, commit }]));
    else if (path === `${apiPath}/repository/commits`) {
      if (commitsUnavailable) { res.statusCode = 503; res.end('{}'); }
      else res.end(JSON.stringify([commit]));
    }
    else if (path === `${apiPath}/merge_requests` || path === `${apiPath}/pipelines`) res.end('[]');
    else { res.statusCode = 404; res.end('{}'); }
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const baseUrl = `http://127.0.0.1:${(mock.address() as { port: number }).port}/forge`;
  const projectUrl = `${baseUrl}/team/engine`;
  const branchUrl = `${projectUrl}/-/tree/${encodeURIComponent(branch)}`;
  const commitUrl = `${projectUrl}/-/commit/${head}`;
  try {
    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/development`);
    await page.getByLabel('GitLab 주소', { exact: true }).fill(baseUrl);
    await page.getByLabel(/GitLab 프로젝트 ID/).fill('42');
    await page.getByLabel(/읽기 API 토큰/).fill(token);
    const history = page.getByRole('checkbox', { name: '기존 브랜치·커밋 포함', exact: true });
    await expect(history).not.toBeChecked();
    await history.check();
    const runPreview = async () => {
      const response = page.waitForResponse(value => new URL(value.url()).pathname === '/api/integrations/gitlab/sync-preview');
      await page.getByRole('button', { name: '연결 미리보기', exact: true }).click();
      return response;
    };
    const result = page.getByRole('region', { name: 'GitLab 연결 미리보기', exact: true });
    expect((await runPreview()).ok()).toBeTruthy();
    await expect(result.getByRole('region', { name: '저장소 42', exact: true })).toContainText('커밋 조회 실패');
    commitsUnavailable = false;
    const preview = await runPreview();
    expect(preview.ok(), await preview.text()).toBeTruthy();
    expect(preview.request().postDataJSON()).toMatchObject({ includeHistory: true });
    const summary = result.getByLabel('미리보기 집계');
    await expect(summary).toContainText('조회 브랜치 1');
    await expect(summary).toContainText('조회 커밋 1');
    const candidates = result.getByRole('region', { name: '티켓 연결 후보', exact: true });
    await expect(candidates.getByRole('listitem').filter({ hasText: branch })).toContainText('브랜치');
    await expect(candidates.getByRole('listitem').filter({ hasText: title })).toContainText('커밋');
    const bounds = await result.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360);
    expect(await settings()).toEqual(original);
    expect((await workspace()).gitlabLinks.filter(link => link.issueId === issue.id)).toHaveLength(0);

    await history.uncheck();
    await expect(result).toHaveCount(0);
    await history.check();
    const savedResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/integrations/gitlab' && response.request().method() === 'PATCH');
    await page.getByRole('button', { name: '연결 설정 저장', exact: true }).click();
    const saved = await savedResponse;
    expect(saved.ok(), await saved.text()).toBeTruthy();
    const runs = await (await request.get('/api/automation-runs')).json();
    const syncResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/integrations/gitlab/sync');
    await page.getByRole('button', { name: '지금 동기화', exact: true }).click();
    const sync = await syncResponse;
    expect(sync.ok(), await sync.text()).toBeTruthy();
    expect(sync.request().postDataJSON()).toEqual({ expectedVersion: (await saved.json() as GitlabSettings).version, includeHistory: true });
    await expect(page.getByRole('status', { name: '기존 개발 이력 동기화 결과', exact: true })).toContainText('브랜치 1개 · 커밋 1개 조회');
    const activity = page.getByRole('region', { name: '연결된 개발 활동', exact: true });
    await expect(activity.getByRole('region', { name: '브랜치', exact: true }).getByRole('link', { name: new RegExp(issue.key) })).toHaveAttribute('href', `${branchUrl}?ref_type=heads`);
    await expect(activity.getByRole('region', { name: '커밋', exact: true }).getByRole('link', { name: new RegExp(title) })).toHaveAttribute('href', commitUrl);
    expect((await workspace()).issues.find(value => value.id === issue.id)).toMatchObject({ status: issue.status, version: issue.version });
    expect(await (await request.get('/api/automation-runs')).json()).toEqual(runs);
    expect(reads.filter(read => read.path.endsWith('/repository/branches'))).toHaveLength(3);
    expect(reads.filter(read => read.path.endsWith('/repository/commits'))).toHaveLength(3);
    expect(reads.every(read => read.method === 'GET' && read.token === token)).toBeTruthy();
  } finally {
    try {
      const current = await settings();
      if (current.baseUrl === baseUrl) {
        const cleared = await request.patch('/api/integrations/gitlab', { data: { expectedVersion: current.version, baseUrl: '', projectIds: [], token: '', webhookSecret: '', signingToken: '' } });
        expect(cleared.ok(), await cleared.text()).toBeTruthy();
      }
      await request.delete(`/api/issues/${issue.id}`);
    } finally {
      mock.closeAllConnections();
      await new Promise<void>(resolve => mock.close(() => resolve()));
    }
  }
});

test('360px에서 배포 환경을 미리 보고 일치하는 배포 성공을 티켓 기록에서 확인한다', async ({ page, request }) => {
  const integrationPath = '/api/integrations/gitlab';
  const rulesPath = '/api/automation-rules';
  const original = await (await request.get(integrationPath)).json() as GitlabSettings;
  expect(original.baseUrl).toBe('');
  const { projects: [project] } = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const title = `배포 자동화 검증 ${randomUUID()}`;
  const createdIssue = await request.post('/api/issues', { data: { projectId: project.id, title } });
  expect(createdIssue.status()).toBe(201);
  const issue = await createdIssue.json() as Issue;
  const repositoryId = 42;
  const baseUrl = 'https://git.example.test';
  const projectUrl = `${baseUrl}/team/repo`;
  const secret = 'synthetic-deployment-automation';
  const environment = 'production/eu';
  let rule: AutomationRule | undefined;
  async function send(data: Record<string, unknown>, event: string) {
    const response = await request.post(`${integrationPath}/webhook`, { data, headers: {
      'X-Gitlab-Token': secret, 'X-Gitlab-Event': event, 'X-Gitlab-Event-UUID': randomUUID(),
    } });
    expect(response.ok(), await response.text()).toBeTruthy();
    return await response.json() as { runs: AutomationRun[] };
  }
  const readTicket = async () => {
    const snapshot = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
    return snapshot.issues.find(item => item.id === issue.id);
  };

  try {
    const configured = await request.patch(integrationPath, { data: { expectedVersion: original.version,
      baseUrl, projectIds: [repositoryId], webhookSecret: secret } });
    expect(configured.ok(), await configured.text()).toBeTruthy();
    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/development`);
    const settings = page.getByRole('region', { name: 'GitLab 상태 자동화 설정', exact: true });
    await settings.getByRole('button', { name: '규칙 만들기', exact: true }).click();
    const editor = settings.getByRole('region', { name: '자동화 규칙 편집', exact: true });
    await editor.getByLabel('자동화 규칙 이름', { exact: true }).fill('운영 배포 성공 후 완료');
    await editor.getByLabel('자동화 이벤트', { exact: true }).selectOption('deployment.succeeded');
    await editor.getByLabel('자동화 배포 환경', { exact: true }).fill(environment);
    await expect(editor.getByLabel('자동화 브랜치 패턴', { exact: true })).toHaveCount(0);
    await editor.getByLabel('자동화 저장소 42', { exact: true }).check();
    await editor.getByLabel('자동화 출발 상태 할 일', { exact: true }).check();
    await editor.getByLabel('자동화 도착 상태', { exact: true }).selectOption('done');
    await editor.getByLabel(`${issue.key} 자동화 미리보기 선택`, { exact: true }).check();

    const sample = editor.getByLabel('미리보기 배포 환경', { exact: true });
    const preview = editor.getByRole('button', { name: '변경 없이 미리보기', exact: true });
    await sample.fill('Production/eu');
    await preview.click();
    await expect(editor.locator('.automation-preview-outcome')).toContainText('배포 환경 이름이 일치하지 않습니다.');
    await sample.fill(environment);
    await preview.click();
    await expect(editor.locator('.automation-preview-outcome')).toContainText('변경 예정');
    expect((await readTicket())?.status).toBe(issue.status);

    const create = page.waitForResponse(response => new URL(response.url()).pathname === rulesPath && response.request().method() === 'POST');
    const save = editor.getByRole('button', { name: '규칙 저장', exact: true });
    await save.click();
    const created = await create;
    expect(created.status(), await created.text()).toBe(201);
    rule = await created.json() as AutomationRule;
    expect(rule).toMatchObject({ trigger: 'deployment.succeeded', environment, enabled: false });
    await editor.getByLabel('자동화 규칙 활성화', { exact: true }).check();
    const enable = page.waitForResponse(response => new URL(response.url()).pathname === `${rulesPath}/${rule?.id}` && response.request().method() === 'PATCH');
    await save.click();
    const enabled = await enable;
    expect(enabled.ok(), await enabled.text()).toBeTruthy();
    rule = await enabled.json() as AutomationRule;
    expect(rule.enabled).toBe(true);

    const sha = 'd'.repeat(40);
    const gitlabProject = { id: repositoryId, web_url: projectUrl, path_with_namespace: 'team/repo' };
    await send({ object_kind: 'merge_request', project: gitlabProject, object_attributes: {
      id: 555, iid: 23, target_project_id: repositoryId, state: 'merged', action: 'merge', source_branch: 'feature/rollout',
      title: `${issue.key} rollout`, sha: 'e'.repeat(40), merge_commit_sha: sha, url: `${projectUrl}/-/merge_requests/23`,
      updated_at: new Date().toISOString(),
    } }, 'Merge Request Hook');
    const { runs: [run] } = await send({ object_kind: 'deployment', project: gitlabProject, deployment_id: 731,
      status: 'success', environment, environment_tier: 'production', status_changed_at: new Date().toISOString(),
      commit_url: `${projectUrl}/-/commit/${sha}`, short_sha: sha.slice(0, 8),
    }, 'Deployment Hook');
    expect(run).toMatchObject({ issueId: issue.id, outcome: 'changed', context: { environment, objectId: '731' } });

    await settings.getByRole('button', { name: '자동화 설정 새로고침', exact: true }).click();
    const row = settings.getByRole('region', { name: '자동화 실행 기록', exact: true }).getByRole('row').filter({ hasText: issue.key });
    await expect(row).toContainText(`배포 #731 · 환경 ${environment}`);
    await row.getByRole('button', { name: issue.key, exact: true }).click();
    const panel = page.getByRole('dialog', { name: title, exact: true });
    await expect(issuePropertyButton(await issueProperties(panel), '상태')).toHaveAccessibleName('상태: 완료');
    const history = panel.getByRole('region', { name: 'GitLab 상태 자동화 기록', exact: true });
    await expect(history).toContainText(`배포 #731 · 환경 ${environment}`);
  } finally {
    if (rule) {
      const latest = (await (await request.get(rulesPath)).json() as AutomationRule[]).find(item => item.id === rule?.id);
      if (latest) await request.delete(`${rulesPath}/${latest.id}?expectedVersion=${latest.version}`);
    }
    const current = await (await request.get(integrationPath)).json() as GitlabSettings;
    if (current.baseUrl === baseUrl) await request.patch(integrationPath, { data: { expectedVersion: current.version,
      baseUrl: '', projectIds: [], webhookSecret: '', signingToken: '', token: '' } });
    await request.delete(`/api/issues/${issue.id}`);
  }
});

test('360px에서 파이프라인 실행 유형과 참조 범위를 미리 보고 일치하는 결과만 티켓에 적용한다', async ({ page, request }) => {
  const settingsPath = '/api/integrations/gitlab';
  const rulesPath = '/api/automation-rules';
  const unique = randomUUID();
  const baseUrl = 'https://git.example.test';
  const repositoryId = 42;
  const secret = `synthetic-pipeline-automation-${unique}`;
  const workspace = async () => await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const readSettings = async () => await (await request.get(settingsPath)).json() as GitlabSettings;
  const original = await readSettings();
  expect(original.baseUrl).toBe('');
  const { projects: [project] } = await workspace();
  const title = `파이프라인 자동화 검증 ${unique}`;
  const ruleName = `브랜치 푸시 성공 후 완료 ${unique.slice(0, 8)}`;
  const createdIssue = await request.post('/api/issues', { data: { projectId: project.id, title } });
  expect(createdIssue.status(), await createdIssue.text()).toBe(201);
  const issue = await createdIssue.json() as Issue;
  const ref = `feature/${issue.key}`;
  const sourceMismatch = '규칙에서 선택한 파이프라인 실행 유형이 아닙니다.';
  const refKindMismatch = '규칙에서 선택한 파이프라인 참조 유형이 아닙니다.';
  let rule: AutomationRule | undefined;

  async function pipeline(id: number, classification: { source?: 'push' | 'schedule'; tag?: boolean }, reference = ref) {
    const response = await request.post(`${settingsPath}/webhook`, {
      headers: { 'X-Gitlab-Event': 'Pipeline Hook', 'X-Gitlab-Token': secret, 'webhook-id': randomUUID() },
      data: {
        object_kind: 'pipeline', project: { id: repositoryId, web_url: `${baseUrl}/team/pipeline-automation` },
        object_attributes: { id, ref: reference, status: 'success', sha: 'f'.repeat(40), updated_at: new Date().toISOString(), ...classification },
      },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return await response.json() as { runs: AutomationRun[] };
  }
  const readTicket = async () => (await workspace()).issues.find(item => item.id === issue.id);

  try {
    const configured = await request.patch(settingsPath, { data: { expectedVersion: original.version,
      baseUrl, projectIds: [repositoryId], webhookSecret: secret } });
    expect(configured.ok(), await configured.text()).toBeTruthy();
    await page.setViewportSize({ width: 360, height: 820 });
    await page.goto(`/#/${project.id}/development`);
    const settings = page.getByRole('region', { name: 'GitLab 상태 자동화 설정', exact: true });
    await settings.getByRole('button', { name: '규칙 만들기', exact: true }).click();
    const editor = settings.getByRole('region', { name: '자동화 규칙 편집', exact: true });
    await editor.getByLabel('자동화 규칙 이름', { exact: true }).fill(ruleName);
    await editor.getByLabel('자동화 이벤트', { exact: true }).selectOption('pipeline.succeeded');
    await editor.getByLabel('자동화 참조 패턴', { exact: true }).fill('feature/*');
    const sources = editor.getByRole('group', { name: '자동화 파이프라인 실행 유형', exact: true });
    await sources.getByRole('checkbox', { name: '푸시', exact: true }).check();
    const ruleRef = editor.getByLabel('자동화 파이프라인 참조 유형', { exact: true });
    await ruleRef.selectOption('branch');
    await editor.getByLabel('자동화 저장소 42', { exact: true }).check();
    await editor.getByLabel('자동화 출발 상태 할 일', { exact: true }).check();
    await editor.getByLabel('자동화 도착 상태', { exact: true }).selectOption('done');
    await editor.getByLabel(`${issue.key} 자동화 미리보기 선택`, { exact: true }).check();
    await editor.getByLabel('미리보기 참조', { exact: true }).fill(ref);

    const sampleSource = editor.getByLabel('미리보기 파이프라인 실행 유형', { exact: true });
    const sampleRef = editor.getByLabel('미리보기 파이프라인 참조 유형', { exact: true });
    const preview = editor.getByRole('button', { name: '변경 없이 미리보기', exact: true });
    const outcome = editor.locator('.automation-preview-outcome');
    await sampleSource.selectOption('schedule');
    await sampleRef.selectOption('branch');
    await preview.click();
    await expect(outcome).toContainText(sourceMismatch);
    await sampleSource.selectOption('push');
    await sampleRef.selectOption('tag');
    await preview.click();
    await expect(outcome).toContainText(refKindMismatch);
    await sampleRef.selectOption('branch');
    await preview.click();
    await expect(outcome).toContainText('변경 예정');
    expect(await readTicket()).toMatchObject({ status: 'todo', version: issue.version });
    expect(await (await request.get(`/api/issues/${issue.id}/automation-runs`)).json()).toMatchObject({ items: [] });

    const save = editor.getByRole('button', { name: '규칙 저장', exact: true });
    const createResponse = page.waitForResponse(response => new URL(response.url()).pathname === rulesPath && response.request().method() === 'POST');
    await save.click();
    const created = await createResponse;
    expect(created.status(), await created.text()).toBe(201);
    rule = await created.json() as AutomationRule;
    expect(rule).toMatchObject({ trigger: 'pipeline.succeeded', branchPattern: 'feature/*',
      pipelineSources: ['push'], pipelineRefKind: 'branch', enabled: false });
    await expect(sources.getByRole('checkbox', { name: '푸시', exact: true })).toBeChecked();
    await expect(ruleRef).toHaveValue('branch');
    await editor.getByLabel('자동화 규칙 활성화', { exact: true }).check();
    const enableResponse = page.waitForResponse(response => new URL(response.url()).pathname === `${rulesPath}/${rule?.id}` && response.request().method() === 'PATCH');
    await save.click();
    const enabled = await enableResponse;
    expect(enabled.ok(), await enabled.text()).toBeTruthy();
    rule = await enabled.json() as AutomationRule;
    expect(rule.enabled).toBe(true);

    for (const [id, classification, reason, reference] of [
      [9401, { source: 'schedule', tag: false }, sourceMismatch],
      [9402, { source: 'push', tag: true }, refKindMismatch],
      [9403, { tag: false }, '파이프라인 실행 유형을 확인할 수 없습니다.'],
      [9404, { source: 'push' }, '파이프라인 참조가 브랜치인지 태그인지 확인할 수 없습니다.'],
      [9405, { source: 'push', tag: false }, '참조 이름 패턴이 일치하지 않습니다.', `release/${issue.key}`],
    ] as const) {
      const { runs } = await pipeline(id, classification, reference);
      expect(runs).toMatchObject([{ issueId: issue.id, outcome: 'ignored', reason }]);
      expect(await readTicket()).toMatchObject({ status: 'todo', version: issue.version });
    }
    const { runs } = await pipeline(9406, { source: 'push', tag: false });
    expect(runs).toMatchObject([{ issueId: issue.id, outcome: 'changed', context: { objectId: '9406', pipelineSource: 'push', pipelineTag: false } }]);
    expect(await readTicket()).toMatchObject({ status: 'done', version: issue.version + 1 });

    await settings.getByRole('button', { name: '자동화 설정 새로고침', exact: true }).click();
    const history = settings.getByRole('region', { name: '자동화 실행 기록', exact: true });
    const row = history.getByRole('row').filter({ hasText: '파이프라인 #9406' });
    await expect(row).toContainText('브랜치 · 푸시');
    await row.getByRole('button', { name: issue.key, exact: true }).click();
    const panel = page.getByRole('dialog', { name: title, exact: true });
    await expect(issuePropertyButton(await issueProperties(panel), '상태')).toHaveAccessibleName('상태: 완료');
    await expect(panel.getByRole('region', { name: 'GitLab 상태 자동화 기록', exact: true })).toContainText('브랜치 · 푸시');
  } finally {
    if (rule) {
      const latest = (await (await request.get(rulesPath)).json() as AutomationRule[]).find(item => item.id === rule?.id);
      if (latest) await request.delete(`${rulesPath}/${latest.id}?expectedVersion=${latest.version}`);
    }
    const current = await readSettings();
    if (current.baseUrl === baseUrl) await request.patch(settingsPath, { data: { expectedVersion: current.version,
      baseUrl: '', projectIds: [], webhookSecret: '', signingToken: '', token: '' } });
    await request.delete(`/api/issues/${issue.id}`);
  }
});
