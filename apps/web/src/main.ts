import { createApp } from 'vue'
import { createPinia } from 'pinia'
import '@fontsource/instrument-sans/400.css'
import '@fontsource/instrument-sans/500.css'
import '@fontsource/instrument-sans/600.css'
import '@fontsource/bricolage-grotesque/700.css'
import '@fontsource/jetbrains-mono/400.css'
import './assets/main.css'
import './assets/frame.css'

import App from './App.vue'
import router from './router'
import { config } from './config'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { hasUnsavedChanges } from './components/useDiscardGuard'
import { answerUnsavedChangesQuestions, isDesktop, onDeepLinks } from './platform/desktop'
import { followPageVisibility, startMenuBridge } from './platform/menu'
import { followEditing, recheckEditingOnNavigation } from './platform/editing'
import { openConversation } from './mail/openConversation'
import { followReducedTransparency, vibrant } from './platform/vibrancy'
import { framed } from './platform/frame'
import { useFrameStore } from './stores/frame'
import { startNotificationClicks } from './platform/notifier'
import { onPushClick } from './platform/webPush'
import { desktopLinkRoute, openLinks } from './platform/signInLinks'
import { useAuthStore } from './stores/auth'
import { useComposeStore } from './stores/compose'
import { useMailStore } from './stores/mail'
import { useUpdatesStore } from './stores/updates'

if (vibrant) {
  document.documentElement.classList.add('vibrant')
  followReducedTransparency()
}
// The desktop window frame (assets/frame.css): the sidebar card and the title strip.
if (framed) {
  document.documentElement.classList.add('frame')
}

const app = createApp(App)

app.use(createPinia())
// The desktop app reads the previous sign-in from the keychain before the first screen, so it never flashes the
// sign-in screen. Before the router: installing it starts the first navigation, whose guard must see the sign-in, or
// a reload on a signed-in screen lands on the inbox.
const auth = useAuthStore()
await auth.restore()
app.use(router)

// The desktop app takes sign-in results from the system browser as `tresso://` links. Each carries a one-time answer:
// a page with unsaved changes asks before it is left, and "Keep editing" keeps the link for when the user leaves that
// page (openLinks). The answer belongs to the session that asked for it.
if (isDesktop) {
  const links = openLinks(router)
  auth.onSessionEnd(() => links.forget())
  await onDeepLinks((link) => {
    const route = desktopLinkRoute(link, config.redirectUri, auth.hasPendingSignIn())
    if (route !== null) {
      // A navigation that throws is printed once, by the router itself (router/index.ts).
      links.open(route).catch(() => undefined)
    }
  })
  // Before the app quits (macOS), the shell asks this page whether a settings page holds unsaved changes, and then the
  // user (apps/desktop/src-tauri/src/quit.rs; the restart for an update asks in stores/updates.ts). When the page cannot
  // listen, quitting does not ask.
  answerUnsavedChangesQuestions(hasUnsavedChanges).catch((error: unknown) => console.error('Quitting will not ask about unsaved changes', error))
  // The menu bar (macOS): its actions run here, and its items act only while someone is signed in (the Message menu's
  // while a conversation is open). It does not hold up the first screen; when it cannot start, the items that act in
  // the app stay disabled.
  const editing = followEditing(document)
  recheckEditingOnNavigation(router)
  const page = followPageVisibility(document)
  startMenuBridge(
    {
      router,
      newMessage: () => useComposeStore().openNew(),
      signedIn: () => auth.isAuthenticated && !auth.paymentRequired,
      reload: () => useUpdatesStore().reloadApp(),
      toggleSidebar: () => useFrameStore().toggle(),
      sidebarShown: () => useFrameStore().shown,
      getNewMail: () => useMailStore().syncNow(),
      conversation: openConversation,
      editing: () => editing.editing.value,
      outboxWaiting: () => useMailStore().outbox.length > 0,
      onScreen: () => page.visible.value,
    },
    { listen, invoke },
  ).catch((error: unknown) => console.error('The menu bar could not be connected to the app', error))
  // A click on a notification opens what it is about: a conversation, an event.
  startNotificationClicks(
    (path) => void router.push(path),
    (error) => useComposeStore().notify({ text: `Clicking a notification will not open it: ${error instanceof Error ? error.message : String(error)}`, tone: 'error' }),
  )
} else {
  // A click on a browser notification while Tresso is open opens it here.
  onPushClick((path) => void router.push(path))
}

app.mount('#app')
