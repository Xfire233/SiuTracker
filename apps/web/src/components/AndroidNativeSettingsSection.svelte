<script lang="ts">
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  let writableCalendars = $derived(store.android.deviceCalendars.filter((c) => c.writable));
  let readableCalendars = $derived(store.android.deviceCalendars);
  let reminderStatus = $derived(store.android.reminderStatus);
</script>

{#if store.android.isNative}
  <m3e-card variant="outlined" class="settings-card">
    <div class="settings-card-body">
      <div class="detail-section-head">
        <h2 class="settings-heading">Android 原生提醒状态</h2>
        {#if reminderStatus}
          <span
            class="meta-pill"
            class:sync-pill-error={!reminderStatus.notificationsGranted || !reminderStatus.canScheduleExactAlarms}
          >
            {reminderStatus.notificationsGranted
              ? reminderStatus.canScheduleExactAlarms
                ? '精确闹钟可用'
                : '近似提醒（省电受限）'
              : '未授通知权限'}
          </span>
        {/if}
      </div>

      <span class="setting-desc">
        提醒由系统 <code>AlarmManager</code> 调度并在重启或变更时区后自动重建，后台不驻留 WebView。
        {#if reminderStatus?.scheduledCount !== undefined && store.notificationsEnabled}
          当前已排队 {reminderStatus.scheduledCount} 条未来提醒。
        {/if}
      </span>

      {#if reminderStatus && (!reminderStatus.notificationsGranted || (!reminderStatus.canScheduleExactAlarms && reminderStatus.sdkInt >= 31))}
        <div class="triage-actions">
          {#if !reminderStatus.notificationsGranted}
            <m3e-button
              variant="tonal"
              size="small"
              onclick={() => void store.android.requestReminderPermission()}
            >
              <Icon slot="icon" name="notifications" size={16} />
              授予通知权限
            </m3e-button>
          {/if}
          {#if !reminderStatus.canScheduleExactAlarms && reminderStatus.sdkInt >= 31}
            <m3e-button
              variant="outlined"
              size="small"
              onclick={() => void store.android.openExactAlarmSettings()}
            >
              <Icon slot="icon" name="schedule" size={16} />
              开启精确闹钟权限
            </m3e-button>
          {/if}
        </div>
      {/if}
    </div>
  </m3e-card>

  <m3e-card variant="outlined" class="settings-card">
    <div class="settings-card-body">
      <div class="detail-section-head">
        <h2 class="settings-heading">Android 设备日历（读多写单）</h2>
        <span class="meta-pill">
          {store.android.calendarPermissions.read ? '已授权' : '未授权'}
        </span>
      </div>

      <span class="setting-desc">
        勾选外部日历仅作只读叠加显示（点按可一键复制为待办）；写入默认创建本地独立 <code>SiuTracker</code> 日历并单向推送（App → 系统日历）。映射仅存本机且已排除出 Android Auto Backup。
      </span>

      {#if !store.android.calendarPermissions.read || !store.android.calendarPermissions.write}
        <div class="triage-actions">
          <m3e-button
            variant="filled"
            size="small"
            disabled={store.android.calendarBusy}
            onclick={() => void store.android.requestCalendarPermissions()}
          >
            <Icon slot="icon" name="calendarMonth" size={16} />
            授予日历读写权限
          </m3e-button>
        </div>
      {:else}
        <div class="setting-row">
          <div class="setting-copy">
            <span class="setting-label">单向推送待办到系统日历</span>
            <span class="setting-desc">
              推送所有未完成且带「计划时间」或显式勾选推送的待办；在系统日历中手工编辑托管事件会在下次推送时被覆盖。
            </span>
          </div>
          <m3e-switch
            checked={store.android.calendarPrefs.pushEnabled}
            disabled={store.android.calendarBusy}
            aria-label="单向推送待办到系统日历"
            onchange={(e: Event) => {
              const el = e.currentTarget as HTMLElement & { checked?: boolean };
              void store.android.setCalendarPushEnabled(Boolean(el.checked));
            }}
          ></m3e-switch>
        </div>

        {#if store.android.calendarPrefs.pushEnabled}
          <label class="field-group">
            <span>写入目标日历</span>
            <select
              class="native-input"
              value={store.android.calendarPrefs.targetCalendarId ?? ''}
              disabled={store.android.calendarBusy}
              onchange={(e) =>
                void store.android.selectTargetCalendar((e.currentTarget as HTMLSelectElement).value)}
            >
              {#each writableCalendars as cal (cal.id)}
                <option value={cal.id}>
                  {cal.displayName}{cal.isManaged ? '（本地托管，推荐）' : cal.isLocal ? '（本机）' : `（${cal.accountName || cal.accountType}）`}
                </option>
              {/each}
            </select>
          </label>

          {#if store.android.targetIsCloudCalendar}
            <div class="backup-error" role="status">
              当前选择了云账号日历，为避免多机重复写入，请仅在<strong>一台</strong> Android 设备上开启写入。
            </div>
          {/if}

          <div class="triage-actions">
            <m3e-button
              variant="tonal"
              size="small"
              disabled={store.android.calendarBusy}
              onclick={() => void store.android.pushCalendarNow(true)}
            >
              <Icon slot="icon" name="sync" size={16} />
              立即推送日历
            </m3e-button>
          </div>
        {/if}

        {#if store.android.calendarStatusMessage}
          <span class="trash-meta">{store.android.calendarStatusMessage}</span>
        {/if}

        <m3e-divider></m3e-divider>

        <div class="detail-section-head">
          <span class="setting-label">只读叠加显示的系统日历</span>
          <m3e-button
            variant="text"
            size="extra-small"
            disabled={store.android.calendarBusy}
            onclick={() => void store.android.refreshCalendarState()}
          >
            刷新列表
          </m3e-button>
        </div>

        {#if readableCalendars.length === 0}
          <span class="trash-meta">未在设备上检测到可用日历。</span>
        {:else}
          <div class="editor-slot-list">
            {#each readableCalendars as cal (cal.id)}
              {@const isActiveTarget =
                store.android.calendarPrefs.pushEnabled && store.android.calendarPrefs.targetCalendarId === cal.id}
              <div class="editor-slot-row">
                <m3e-checkbox
                  checked={store.android.calendarPrefs.readCalendarIds.includes(cal.id)}
                  disabled={isActiveTarget}
                  aria-label={`叠加显示日历 ${cal.displayName}`}
                  onchange={(e: Event) => {
                    const el = e.currentTarget as HTMLElement & { checked?: boolean };
                    store.android.toggleReadCalendar(cal.id, Boolean(el.checked));
                  }}
                ></m3e-checkbox>
                <span class="cal-color-dot" style={`background: ${cal.colorHex};`}></span>
                <div class="setting-copy" style="flex: 1; min-width: 0;">
                  <span class="editor-slot-label">{cal.displayName}</span>
                  <span class="trash-meta">
                    {isActiveTarget ? '当前写入目标（自动隐藏防重复）' : cal.accountName || (cal.isLocal ? '本地日历' : cal.accountType)}
                  </span>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </div>
  </m3e-card>
{/if}
