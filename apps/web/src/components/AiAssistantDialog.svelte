<script lang="ts">
  import type { AiScenario } from '@siutracker/core';
  import { aiController } from '../lib/aiController.svelte';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  const SCENARIOS: readonly { id: AiScenario; label: string }[] = [
    { id: 'inbox-triage', label: '收集箱整理' },
    { id: 'capture-breakdown', label: '创建 / 拆解' },
    { id: 'qa-focus', label: '问答与焦点' },
    { id: 'board-design', label: '设计看板' },
  ];

  const BOARD_DESIGN_STARTERS: readonly { label: string; prompt: string }[] = [
    {
      label: '按阶段建研发看板',
      prompt: '请帮我设计一个研发流程看板，包含待评估、开发中、提测、已上线四列',
    },
    {
      label: '工作四象限视图',
      prompt: '请为我的「工作」清单设计一个双列宫格的重要×紧急四象限页面',
    },
    {
      label: '本周推进总览',
      prompt: '请设计一个包含今日焦点、本周截止和无日期高优待办的总览页面',
    },
  ];

  let sessionKeyInput = $state('');
  let stats = $derived(aiController.previewContextStats);

  let targetTask = $derived(
    aiController.scenario === 'capture-breakdown' &&
      aiController.targetTaskId &&
      store.state.tasks[aiController.targetTaskId]?.deletedAt === null
      ? store.state.tasks[aiController.targetTaskId]!
      : null,
  );

  let promptPlaceholder = $derived.by(() => {
    if (aiController.scenario === 'inbox-triage') {
      return '补充整理偏好（例如：帮我按工作/学习归类并标注优先级；留空则自动分析收集箱）…';
    }
    if (aiController.scenario === 'capture-breakdown') {
      return targetTask
        ? '补充拆解要求（例如：拆成 3–5 个可执行子步骤；留空则直接拆解该待办）…'
        : '用自然语言描述要创建的待办或层级计划（例如：准备下周产品评审，包含收集反馈、整理大纲、制作演示）…';
    }
    if (aiController.scenario === 'board-design') {
      return '描述想设计的看板或页面视图（例如：按阶段建研发看板、工作四象限、本周推进总览）…';
    }
    return '输入待办相关问题或调度需求（例如：今天优先做哪 3 件事？留空则推荐今日焦点）…';
  });

  function changePrompt(value: string): void {
    if (aiController.busy || value === aiController.prompt) return;
    aiController.discardProposal();
    aiController.prompt = value;
  }

  async function handleSubmit(): Promise<void> {
    const keyOverride = sessionKeyInput.trim();
    await aiController.submit(keyOverride || undefined);
    if (aiController.hasActiveKey && keyOverride) {
      sessionKeyInput = '';
    }
  }

  function handlePromptKeydown(e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleSubmit();
    }
  }
</script>

<m3e-dialog
  class="detail-dialog ai-dialog"
  open={aiController.dialogOpen}
  onclosed={() => aiController.closeDialog()}
>
  <span slot="header">AI 助手</span>

  <div class="detail-body ai-dialog-body">
    <div class="ai-scenario-tabs" role="group" aria-label="AI 使用场景">
      {#each SCENARIOS as item (item.id)}
        <m3e-button
          variant={aiController.scenario === item.id ? 'tonal' : 'outlined'}
          aria-pressed={aiController.scenario === item.id}
          size="small"
          disabled={aiController.busy}
          onclick={() => aiController.setScenario(item.id)}
        >
          {item.label}
        </m3e-button>
      {/each}
    </div>

    {#if targetTask}
      <div class="ai-target-chip-row">
        <span class="meta-pill ai-target-chip">
          <Icon name="subdirectory" size={14} />
          <span class="ai-target-title">拆解目标：{targetTask.title}</span>
          <m3e-icon-button
            size="extra-small"
            aria-label="清除拆解目标"
            title="切换为自然语言创建待办"
            disabled={aiController.busy}
            onclick={() => aiController.clearTargetTask()}
          >
            <Icon name="close" size={14} />
          </m3e-icon-button>
        </span>
      </div>
    {:else if aiController.scenario === 'capture-breakdown' && aiController.targetTaskId}
      <div class="backup-error" role="alert">
        拆解目标已删除。
        <m3e-button variant="text" disabled={aiController.busy} onclick={() => aiController.clearTargetTask()}>
          清除目标，改为创建待办
        </m3e-button>
      </div>
    {/if}

    <div class="ai-context-summary" aria-live="polite">
      <Icon name="info" size={15} />
      <span>
        发送范围：{stats.taskCount} 条待办（可含备注） · {stats.tagCount} 个标签
        {#if stats.ancestorCount} · {stats.ancestorCount} 级父路径{/if}
        {#if stats.pageCount} · {stats.pageCount} 个页面概览{/if}
        · 约 {stats.approxChars} 字符（不含回收站、同步数据与密钥）
      </span>
    </div>

    {#if !aiController.hasActiveKey}
      <label class="field-group">
        <span>本次会话 API Key（不会写入本地存储）</span>
        <input
          class="native-input"
          type="password"
          autocomplete="off"
          placeholder="输入 API Key 以解锁本次会话请求…"
          bind:value={sessionKeyInput}
        />
      </label>
    {/if}

    {#if aiController.scenario === 'board-design'}
      <m3e-chip-set aria-label="看板设计快捷模板">
        {#each BOARD_DESIGN_STARTERS as starter (starter.label)}
          <m3e-assist-chip
            disabled={aiController.busy}
            onclick={() => changePrompt(starter.prompt)}
          >
            {starter.label}
          </m3e-assist-chip>
        {/each}
      </m3e-chip-set>
    {/if}

    <div class="field-group">
      <label class="sr-only" for="ai-prompt-input">向 AI 助手提问或下达指令</label>
      <textarea
        id="ai-prompt-input"
        class="native-input ai-prompt-textarea"
        rows="3"
        placeholder={promptPlaceholder}
        disabled={aiController.busy}
        value={aiController.prompt}
        oninput={(event) => changePrompt(event.currentTarget.value)}
        onkeydown={handlePromptKeydown}
      ></textarea>
      <div class="ai-prompt-footer">
        <span class="trash-meta">Ctrl/Cmd + Enter 发送</span>
        <m3e-button
          variant="filled"
          size="small"
          disabled={aiController.busy}
          onclick={() => void handleSubmit()}
        >
          <Icon slot="icon" name="autoAwesome" size={18} />
          {aiController.busy ? '生成中…' : '生成建议'}
        </m3e-button>
      </div>
    </div>

    {#if aiController.error}
      <div class="backup-error" role="alert">{aiController.error}</div>
    {/if}

    {#if aiController.answer}
      <div class="ai-answer-box">
        <div class="triage-group-label">助手说明</div>
        <div class="ai-answer-text">{aiController.answer}</div>
      </div>
    {/if}

    {#if aiController.proposalErrors.length > 0}
      <div class="ai-warning-box" role="alert">
        <div class="ai-warning-head">
          <Icon name="warning" size={16} />
          <strong>建议未通过本地校验，没有写入任何修改</strong>
        </div>
        <ul class="ics-warn-list">
          {#each aiController.proposalErrors as err, idx (idx)}
            <li>{err}</li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if aiController.proposal}
      {@const prop = aiController.proposal}
      <div class="ai-proposal-card">
        <div class="ai-proposal-head">
          <div>
            <strong>{prop.summary}</strong>
            <div class="trash-meta">共 {prop.diffs.length} 项修改，确认后可一键撤销</div>
          </div>
        </div>

        {#if prop.warnings.length > 0}
          <div class="ai-warning-box">
            <ul class="ics-warn-list">
              {#each prop.warnings as w, idx (idx)}
                <li>{w}</li>
              {/each}
            </ul>
          </div>
        {/if}

        {#if aiController.staleness.stale}
          <div class="ai-staleness-banner" role="alert">
            <div class="ai-warning-head">
              <Icon name="warning" size={16} />
              <strong>预览已过期，已暂停应用：</strong>
            </div>
            <ul class="ics-warn-list">
              {#each aiController.staleness.reasons as reason, idx (idx)}
                <li>{reason}</li>
              {/each}
            </ul>
            <div>
              <m3e-button
                variant="tonal"
                size="small"
                onclick={() => aiController.recomputeCurrentProposal()}
              >
                <Icon slot="icon" name="restartAlt" size={16} />
                重新计算差异
              </m3e-button>
            </div>
          </div>
        {/if}

        <div class="ai-diff-list">
          {#each prop.diffs as item (item.index)}
            <div class="ai-diff-item">
              <div class="ai-diff-item-head">
                <span class="meta-pill ai-diff-op-pill">{item.label}</span>
                <span class="ai-diff-target">{item.targetTitle}</span>
              </div>
              {#if item.changes.length > 0}
                <div class="ai-diff-deltas">
                  {#each item.changes as delta, cIdx (cIdx)}
                    <div class="ai-diff-delta-row">
                      <span class="ai-diff-field">{delta.field}</span>
                      <span class="ai-diff-before">{delta.before}</span>
                      <span aria-hidden="true">→</span>
                      <span class="ai-diff-after">{delta.after}</span>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        </div>

        <div class="triage-actions">
          <m3e-button
            variant="text"
            size="small"
            onclick={() => aiController.discardProposal()}
          >
            放弃修改
          </m3e-button>
          <m3e-button
            variant="filled"
            size="small"
            disabled={aiController.staleness.stale}
            onclick={() => aiController.confirmProposal()}
          >
            <Icon slot="icon" name="check" size={18} />
            确认应用
          </m3e-button>
        </div>
      </div>
    {/if}
  </div>

  <div slot="actions">
    <m3e-button variant="text" onclick={() => aiController.closeDialog()}>{aiController.busy ? '取消生成并关闭' : '关闭'}</m3e-button>
  </div>
</m3e-dialog>

<style>
  .ai-diff-before,
  .ai-diff-after {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
