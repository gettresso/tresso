import { createRouter, createWebHistory, type RouteLocationRaw } from 'vue-router'
import { chatsFromServer } from '@/platform/whatsapp'
import { useAuthStore } from '@/stores/auth'
import { useChatsStore } from '@/stores/chats'
import { useWhatsAppRelayStore } from '@/stores/whatsappRelay'
import { reportSignedOutReturn } from '@/components/connect/connectChannel'
import AppShell from '@/views/AppShell.vue'
import MailView from '@/views/MailView.vue'

/**
 * WhatsApp's screens open only where WhatsApp is on: the desktop app on macOS, turned on there, and the browser while
 * the copy holds the server's WhatsApp account (a Mac relays the chats). Anywhere else their addresses lead to
 * `elsewhere`. In the browser the copy may still be opening: the address waits for it (chats.serverChats), and opens
 * when that takes too long, after which the screens leave by themselves once the copy says there is no account.
 */
function whatsappOnly(elsewhere: RouteLocationRaw) {
  return async (): Promise<true | RouteLocationRaw> => {
    if (chatsFromServer) {
      return (await useChatsStore().serverChats()) === 'none' ? elsewhere : true
    }
    const whatsapp = useWhatsAppRelayStore()
    await whatsapp.ready()
    return whatsapp.available ? true : elsewhere
  }
}

/**
 * The connect dialog is for connecting: once WhatsApp is connected its address shows the settings. The browser cannot
 * connect WhatsApp (only Tresso for Mac can): its address shows the settings, or Accounts without a chat account.
 */
async function notConnectedYet(): Promise<true | RouteLocationRaw> {
  if (chatsFromServer) {
    return (await useChatsStore().serverChats()) === 'none' ? { name: 'settings-accounts' } : { name: 'settings-whatsapp' }
  }
  const whatsapp = useWhatsAppRelayStore()
  await whatsapp.ready()
  if (!whatsapp.available) {
    return { name: 'settings-accounts' }
  }
  return whatsapp.connected ? { name: 'settings-whatsapp' } : true
}

/**
 * The calendar's query for one occurrence to open: the event (the row the occurrence takes its fields from) and, for
 * one of a series, its recurrence id (see CalendarView).
 */
function eventQuery(eventId: unknown, occurrence: unknown): Record<string, string> {
  const event = typeof eventId === 'string' ? eventId : ''
  return typeof occurrence === 'string' && occurrence !== '' ? { event, occurrence } : { event }
}

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      // Every screen of the signed-in app sits next to the sidebar, which stays put while the screen changes.
      path: '/',
      component: AppShell,
      children: [
        { path: '', name: 'unified', component: MailView },
        { path: 'inbox/:threadId', name: 'unified-thread', component: MailView },
        // Where notifications lead (mailNotificationPath): the conversation, in the Unified Inbox.
        { path: 'thread/:threadId', redirect: (to) => ({ name: 'unified-thread', params: { threadId: to.params.threadId } }) },
        { path: 'accounts/:accountId', name: 'account', component: MailView },
        { path: 'accounts/:accountId/:threadId', name: 'account-thread', component: MailView },
        { path: 'smart/:smartInboxId', name: 'smart-inbox', component: MailView },
        { path: 'smart/:smartInboxId/manage', name: 'smart-inbox-manage', component: MailView },
        { path: 'smart/:smartInboxId/:threadId', name: 'smart-inbox-thread', component: MailView },
        { path: 'batches', name: 'batches', component: MailView },
        { path: 'batches/:threadId', name: 'batches-thread', component: MailView },
        { path: 'cleanup', name: 'cleanup', component: MailView },
        // WhatsApp chats, for the chat screens (the WhatsApp plan's WP6): in the Unified Inbox, and their own list.
        { path: 'chats/:chatId', name: 'unified-chat', component: MailView, beforeEnter: whatsappOnly({ name: 'unified' }) },
        { path: 'whatsapp', name: 'whatsapp', component: MailView, beforeEnter: whatsappOnly({ name: 'unified' }) },
        { path: 'whatsapp/:chatId', name: 'whatsapp-chat', component: MailView, beforeEnter: whatsappOnly({ name: 'unified' }) },
        { path: 'triage', name: 'triage', component: () => import('@/views/TriageView.vue'), meta: { requiresAuth: true } },
        { path: 'search', name: 'search', component: () => import('@/views/SearchView.vue'), meta: { requiresAuth: true } },
        { path: 'todos', name: 'todos', component: () => import('@/views/TodosView.vue'), meta: { requiresAuth: true } },
        { path: 'todos/:todoId', name: 'todo', component: () => import('@/views/TodosView.vue'), meta: { requiresAuth: true } },
        { path: 'brief', name: 'brief', component: () => import('@/views/DailyBriefView.vue'), meta: { requiresAuth: true } },
        { path: 'brief/:briefId', name: 'brief-edition', component: () => import('@/views/DailyBriefView.vue'), meta: { requiresAuth: true } },
        { path: 'calendar/:view(day|week|month|agenda)?/:date(\\d{4}-\\d{2}-\\d{2})?', name: 'calendar', component: () => import('@/views/CalendarView.vue'), meta: { requiresAuth: true } },
        // Where calendar notifications lead (calendarNotificationTarget): the calendar opens the event at its occurrence.
        { path: 'calendar/events/:eventId', redirect: (to) => ({ name: 'calendar', query: eventQuery(to.params.eventId, to.query.occurrence) }) },
        { path: 'drafts', name: 'drafts', component: () => import('@/views/DraftsView.vue'), meta: { requiresAuth: true } },
        { path: 'outbox', name: 'outbox', component: () => import('@/views/OutboxView.vue'), meta: { requiresAuth: true } },
        { path: 'waiting', name: 'waiting', component: () => import('@/views/WaitingOnView.vue'), meta: { requiresAuth: true } },
        {
          path: 'settings',
          component: () => import('@/views/SettingsLayout.vue'),
          meta: { requiresAuth: true },
          children: [
            { path: '', redirect: { name: 'settings-accounts' } },
            { path: 'accounts', name: 'settings-accounts', component: () => import('@/views/SettingsAccountsView.vue') },
            { path: 'accounts/new', name: 'settings-accounts-new', component: () => import('@/views/AddAccountView.vue') },
            // Add several accounts: pasting the addresses, then the list (an assistant's link opens the list).
            { path: 'accounts/import/:importId?', name: 'settings-accounts-import', component: () => import('@/views/SettingsAccountsImportView.vue') },
            {
              path: 'whatsapp',
              name: 'settings-whatsapp',
              // The browser shows the server's account read only; the desktop app its own WhatsApp.
              component: () => (chatsFromServer ? import('@/views/SettingsWhatsAppBrowserView.vue') : import('@/views/SettingsWhatsAppView.vue')),
              beforeEnter: whatsappOnly({ name: 'settings-accounts' }),
            },
            // The connect dialog over Settings, WhatsApp, as accounts/new is for mail.
            { path: 'whatsapp/connect', name: 'settings-whatsapp-connect', component: () => import('@/views/SettingsWhatsAppView.vue'), beforeEnter: notConnectedYet },
            { path: 'signatures', name: 'settings-signatures', component: () => import('@/views/SettingsSignaturesView.vue') },
            { path: 'brief', name: 'settings-brief', component: () => import('@/views/SettingsBriefView.vue') },
            { path: 'calendar', name: 'settings-calendar', component: () => import('@/views/SettingsCalendarView.vue') },
            // Apps (the "Settings: apps" boards): one page for everything connected, with the AI assistants and the
            // activity log under it. Meeting apps, access tokens and connected apps keep their own addresses.
            { path: 'apps', name: 'settings-apps', component: () => import('@/views/SettingsAppsView.vue') },
            { path: 'apps/assistants', name: 'settings-apps-assistants', component: () => import('@/views/SettingsAssistantsView.vue') },
            { path: 'apps/activity', name: 'settings-apps-activity', component: () => import('@/views/SettingsAppActivityView.vue') },
            { path: 'meeting-apps', name: 'settings-meeting-apps', component: () => import('@/views/SettingsMeetingAppsView.vue') },
            { path: 'access-tokens', name: 'settings-access-tokens', component: () => import('@/views/SettingsAccessTokensView.vue') },
            // Connected apps are on the AI assistants and apps page now; the old address leads there.
            { path: 'connected-apps', name: 'settings-connected-apps', redirect: { name: 'settings-apps-assistants' } },
            { path: 'smart-inboxes', name: 'settings-smart-inboxes', component: () => import('@/views/SettingsSmartInboxesView.vue') },
            { path: 'smart-inboxes/:smartInboxId', name: 'settings-smart-inbox', component: () => import('@/views/SettingsSmartInboxEditView.vue') },
            { path: 'notifications', name: 'settings-notifications', component: () => import('@/views/SettingsNotificationsView.vue') },
            { path: 'batches', name: 'settings-batches', component: () => import('@/views/SettingsBatchesView.vue') },
            { path: 'updates', name: 'settings-updates', component: () => import('@/views/SettingsUpdatesView.vue') },
            { path: 'billing', name: 'settings-billing', component: () => import('@/views/SettingsBillingView.vue') },
            // A settings page that does not exist (a mistyped or outdated link) shows the first one.
            { path: ':pathMatch(.*)*', redirect: { name: 'settings-accounts' } },
          ],
        },
      ],
    },
    { path: '/auth/callback', name: 'auth-callback', component: () => import('@/views/AuthCallbackView.vue') },
    // Any other path (a mistyped or outdated link) shows the Unified Inbox rather than an empty window.
    { path: '/:pathMatch(.*)*', redirect: { name: 'unified' } },
  ],
})

// Signed-out visitors land on the sign-in screen, which keeps where they were going for after the sign-in.
router.beforeEach((to) => {
  if (to.matched.some((record) => record.meta.requiresAuth) && !useAuthStore().isAuthenticated) {
    // A provider's page sent back a tab that is not signed in, which cannot finish connecting the account: the tab
    // that waits for it is told, instead of waiting until the sign-in expires. That return is not kept for after the
    // sign-in either: its answer belongs to the tab that waits.
    if (to.name === 'settings-accounts-new') {
      reportSignedOutReturn(to.query)
      return { name: 'unified' }
    }
    // The answer to signing an account in again (or allowing its calendars, or connecting an address of an import list)
    // holds a one-time code: it is not kept in the address bar and for after the sign-in. The page is, where the account
    // or the list still says what it needs.
    if ((to.name === 'settings-accounts' || to.name === 'settings-accounts-import') && to.query.provider !== undefined) {
      return { name: 'unified', query: { returnTo: to.path } }
    }
    return { name: 'unified', query: { returnTo: to.fullPath } }
  }
  return true
})

/**
 * Every navigation that throws (a page whose code could not be loaded, a guard that failed) is printed once, here, as
 * vue-router prints it itself. The router prints it only while no error handler is registered at all, and pages and
 * composables register their own to follow their navigations (the smart inbox page, the discard guard), so without
 * this one a failure would go unprinted while one of them listens. Those handlers print nothing.
 */
router.onError((error: unknown) => {
  console.error(error)
})

export default router
