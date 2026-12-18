---
'@sssb/kit': patch
---

### Your own entries in SSSB's user menu, and a touch size for it and the bell

**Kind.** seam

**Action.** optional

**What changed.** SSSB's user menu now takes entries of your app's, shown before Sign out. The menu and the
notification bell also take a touch size, which gives the menu's trigger, its rows and the bell's button a hit area of at
least 44 px. You give both through `FrameControlsProvider` (`@sssb/kit/components/frame-controls`, new), wrapped around
the frame in each host. That is how they reach the user menu the server builds in real mode (`RealUserMenu`), whose props are written on the server, where the functions your entries take cannot be. `UserMenu` and `RealUserMenu` also take `items` and
`size` as props, and `NotificationBell` takes `size`; a prop wins over the provider.

**To adopt.** Write your entries as Mantine `Menu.Item`s in a `'use client'` module, taking the page's address from
each host as the nav does. Then wrap the frame in both hosts:

```tsx
// src/app/[locale]/(protected)/frame-glue.tsx, around <AppFrame>
<FrameControlsProvider userMenuItems={<MenuItems hrefFor={(page) => `/${locale}/${page}`} />} size="touch">
// src/demo-static/app.tsx, around <DemoShell>
<FrameControlsProvider userMenuItems={<MenuItems hrefFor={(page) => `#/${page}`} />} size="touch">
```

**Now deletable.** A person menu of your own, built because SSSB's menu took no entries of yours, and its own sign-out
copy. SSSB's menu signs out through the identity provider's client in real mode, so the page reached next no longer
shows the person signed in. A bell of your own kept only for a larger hit area.
