import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import type { Issue, ProjectWorkflow, WorkspaceSnapshot } from '../../shared/types';

test('워크플로 편집 중 검색 이동 승인은 남아 있는 설정 초안을 실제로 버린다',async({page,request})=>{
  const data=await(await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const project=data.projects[0];
  const baseline=await(await request.get(`/api/projects/${project.id}/workflow`)).json() as ProjectWorkflow;
  const issue=await(await request.post('/api/issues',{data:{projectId:project.id,title:`설정에서 검색 이동 ${randomUUID()}`,cycleId:data.planningItems?.find(item=>item.projectId===project.id&&item.kind==='cycle')?.id}})).json() as Issue;
  try{
    await page.goto(`/#/${project.id}/settings?section=work`);
    const workflow=page.getByRole('region',{name:'프로젝트 워크플로 설정'});
    const name=workflow.getByLabel('상태 1 이름',{exact:true});
    await expect(name).toHaveValue(baseline.statuses[0].label);
    await name.fill('검색 이동으로 버릴 설정');
    await page.getByRole('button',{name:'통합 검색',exact:true}).click();
    const search=page.getByRole('dialog',{name:'통합 검색'});
    if(issue.cycle){await search.getByRole('textbox').fill(issue.cycle);await expect(search.getByText(data.issues[0].key,{exact:true})).toBeVisible();}
    await search.getByRole('textbox').fill(issue.title);
    page.once('dialog',dialog=>dialog.dismiss());await search.getByRole('button').filter({hasText:issue.title}).click();
    // The modal search dialog hides the page behind it from the accessibility tree, so read the kept draft through includeHidden.
    const nameBehindSearch=page.getByRole('region',{name:'프로젝트 워크플로 설정',includeHidden:true}).getByLabel('상태 1 이름',{exact:true});
    await expect(search).toBeVisible();await expect(nameBehindSearch).toHaveValue('검색 이동으로 버릴 설정');
    page.once('dialog',dialog=>dialog.accept());await search.getByRole('button').filter({hasText:issue.title}).click();
    await expect(page).toHaveURL(new RegExp(`/issues\\?issue=${issue.id}$`));
    await page.getByRole('button',{name:'업무 상세 닫기',exact:true}).click();
    await page.getByRole('button',{name:'워크스페이스 설정',exact:true}).click();
    // The sidebar opens the default section; the workflow editor is in '업무 구성'.
    await page.getByRole('navigation',{name:'설정 섹션'}).getByRole('button',{name:'업무 구성',exact:true}).click();
    await expect(name).toHaveValue(baseline.statuses[0].label);
    const stored=await(await request.get(`/api/projects/${project.id}/workflow`)).json() as ProjectWorkflow;
    expect(stored).toEqual(baseline);
  }finally{await request.delete(`/api/issues/${issue.id}`);}
});
