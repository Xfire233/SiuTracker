<script lang="ts">
  import type { IconName } from '../lib/icons';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  interface OnboardingStep {
    icon: IconName;
    title: string;
    body: string;
    hints: readonly string[];
  }

  const STEPS: readonly OnboardingStep[] = [
    {
      icon: 'layers',
      title: '需要时，把待办变成清单',
      body: '普通条目保持简洁；点开任意待办详情开启「设为清单」，就能继续加子项并作为归类目标。长期分组还可进一步设为「持久清单」。',
      hints: ['工作 / 版本研发', '生活 / 购物清单'],
    },
    {
      icon: 'inbox',
      title: '随时记下，有空再整理',
      body: '点底栏「新建」会从底部弹出输入框，单手就能写。暂时不想分类的先放「收集箱」，点右下角「开始整理」逐条放好。',
      hints: ['@明天 !高 #标签', '多行粘贴自动拆条'],
    },
    {
      icon: 'wbSunny',
      title: '重要程度和日期分开管',
      body: '购物清单不用填日期，直接当勾选清单用；重要事项用优先级标颜色，今天必做的加入「今日焦点」钉在顶部。',
      hints: ['紧急 / 高 / 中 / 低', '加入「今日焦点」'],
    },
    {
      icon: 'dashboard',
      title: '底栏和页面按你的习惯改',
      body: '在「更多 → 底栏与菜单」里，可以把「工作」直接钉到底栏；标签、看板、日历和四象限页面也都在「更多」里。',
      hints: ['更多 → 底栏与菜单', '四象限页面模板'],
    },
  ];

  let stepIndex = $state(0);

  $effect(() => {
    if (store.onboardingOpen) {
      stepIndex = 0;
    }
  });

  let currentStep = $derived(STEPS[stepIndex] ?? STEPS[0]!);
  let isLastStep = $derived(stepIndex >= STEPS.length - 1);
</script>

<m3e-dialog
  class="onboarding-dialog"
  open={store.onboardingOpen}
  onclosed={() => store.dismissOnboarding()}
>
  <span slot="header">欢迎使用 SiuTracker</span>

  <div class="onboarding-body">
    <div class="onboarding-hero">
      <div class="onboarding-icon-badge">
        <Icon name={currentStep.icon} size={28} />
      </div>
      <span class="meta-pill onboarding-counter">{stepIndex + 1} / {STEPS.length}</span>
    </div>

    <h3 class="onboarding-title">{currentStep.title}</h3>
    <p class="onboarding-copy">{currentStep.body}</p>

    <div class="onboarding-hints">
      {#each currentStep.hints as hint (hint)}
        <span class="meta-pill onboarding-chip">{hint}</span>
      {/each}
    </div>

    <div class="onboarding-dots" aria-hidden="true">
      {#each STEPS as step, idx (step.title)}
        <span class="onboarding-dot" class:active={idx === stepIndex}></span>
      {/each}
    </div>
  </div>

  <div slot="actions" class="onboarding-actions">
    <m3e-button class="onboarding-skip" variant="text" onclick={() => store.dismissOnboarding()}>
      跳过
    </m3e-button>
    {#if stepIndex > 0}
      <m3e-button variant="text" onclick={() => (stepIndex -= 1)}>上一步</m3e-button>
    {/if}
    {#if isLastStep}
      <m3e-button variant="filled" onclick={() => store.dismissOnboarding()}>开始使用</m3e-button>
    {:else}
      <m3e-button variant="filled" onclick={() => (stepIndex += 1)}>下一步</m3e-button>
    {/if}
  </div>
</m3e-dialog>
