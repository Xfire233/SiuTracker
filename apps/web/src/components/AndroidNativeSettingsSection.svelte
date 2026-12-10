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
        <h2 class="settings-heading">手机系统提醒</h2>
        {#if reminderStatus}
          <span
            class="meta-pill"
            class:sync-pill-error={!reminderStatus.notificationsGranted || !reminderStatus.canScheduleExactAlarms}
          >
            {reminderStatus.notificationsGranted
              ? reminderStatus.canScheduleExactAlarms
                ? '可准时提醒'
                : '可能延迟（省电受限）'
              : '未开通知权限'}
          </span>
        {/if}
      </div>

      <span class="setting-desc">
        到点后由手机系统直接弹窗提醒，不需要把应用挂在后台；重启手机或换时区后也会自动重新排好。
        {#if reminderStatus?.scheduledCount !== undefined && store.notificationsEnabled}
          当前已排好 {reminderStatus.scheduledCount} 条后续提醒。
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
              开启通知权限
            </m3e-button>
          {/if}
          {#if !reminderStatus.canScheduleExactAlarms && reminderStatus.sdkInt >= 31}
            <m3e-button
              variant="outlined"
              size="small"
              onclick={() => void store.android.openExactAlarmSettings()}
            >
              <Icon slot="icon" name="schedule" size={16} />
              允许准时提醒
            </m3e-button>
          {/if}
        </div>
      {/if}
    </div>
  </m3e-card>

  <m3e-card variant="outlined" class="settings-card">
    <div class="settings-card-body">
      <div class="detail-section-head">
        <h2 class="settings-heading">手机系统日历</h2>
        <span class="meta-pill">
          {store.android.calendarPermissions.read ? '已开启权限' : '未开启权限'}
        </span>
      </div>

      <span class="setting-desc">
        可以把手机里的其他日历叠加显示在日程页里（只看不改，点按可复制为待办）；开启推送后，会把带计划时间或你单独勾选的待办单向同步到指定日历里。在系统日历里手动改过的内容，下次同步会被这里覆盖。换机时云备份不会带走日历绑定关系，重新选一次即可。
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
            开启日历权限
          </m3e-button>
        </div>
      {:else}
        <div class="setting-row">
          <div class="setting-copy">
            <span class="setting-label">把待办推送到系统日历</span>
            <span class="setting-desc">
              开启后会同步所有未完成且带「计划时间」或手动勾选推送的待办；在系统日历里手动改过的内容，下次同步会被这里覆盖。
            </span>
          </div>
          <m3e-switch
            checked={store.android.calendarPrefs.pushEnabled}
            disabled={store.android.calendarBusy}
            aria-label="把待办推送到系统日历"
            onchange={(e: Event) => {
              const el = e.currentTarget as HTMLElement & { checked?: boolean };
              void store.android.setCalendarPushEnabled(Boolean(el.checked));
            }}
          ></m3e-switch>
        </div>

        {#if store.android.calendarPrefs.pushEnabled}
          <label class="field-group">
            <span>推送到哪个日历</span>
            <select
              class="native-input"
              value={store.android.calendarPrefs.targetCalendarId ?? ''}
              disabled={store.android.calendarBusy}
              onchange={(e) =>
                void store.android.selectTargetCalendar((e.currentTarget as HTMLSelectElement).value)}
            >
              {#each writableCalendars as cal (cal.id)}
                <option value={cal.id}>
                  {cal.displayName}{cal.isManaged ? '（本机专用，推荐）' : cal.isLocal ? '（本机日历）' : `（${cal.accountName || cal.accountType}）`}
                </option>
              {/each}
            </select>
          </label>

          {#if store.android.targetIsCloudCalendar}
            <div class="backup-error" role="status">
              你选的是云端同步日历，多台手机同时开启推送会重复生成日程，建议只在<strong>一台</strong>手机上开启。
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
              立即同步到日历
            </m3e-button>
          </div>
        {/if}

        {#if store.android.calendarStatusMessage}
          <span class="trash-meta">{store.android.calendarStatusMessage}</span>
        {/if}

        <m3e-divider></m3e-divider>

        <div class="detail-section-head">
          <span class="setting-label">叠加显示的系统日历（只看不改）</span>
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
          <span class="trash-meta">手机里没有找到可用的日历。</span>
        {:else}
          <div class="editor-slot-list">
            {#each readableCalendars as cal (cal.id)}
              {@const isActiveTarget =
                store.android.calendarPrefs.pushEnabled && store.android.calendarPrefs.targetCalendarId === cal.id}
              <div class="editor-slot-row">
                <m3e-checkbox
                  checked={store.android.calendarPrefs.readCalendarIds.includes(cal.id)}
                  disabled={isActiveTarget}
                  aria-label={`显示日历 ${cal.displayName}`}
                  onchange={(e: Event) => {
                    const el = e.currentTarget as HTMLElement & { checked?: boolean };
                    store.android.toggleReadCalendar(cal.id, Boolean(el.checked));
                  }}
                ></m3e-checkbox>
                <span class="cal-color-dot" style={`background: ${cal.colorHex};`}></span>
                <div class="setting-copy" style="flex: 1; min-width: 0;">
                  <span class="editor-slot-label">{cal.displayName}</span>
                  <span class="trash-meta">
                    {isActiveTarget ? '正在接收待办推送（已自动隐藏，避免重复）' : cal.accountName || (cal.isLocal ? '本机日历' : cal.accountType)}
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
