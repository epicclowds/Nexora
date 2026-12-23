# Appearance and dashboard layout

**Settings → Appearance & Branding** (`dashboard.manage`) adapts the dashboard to your network. Changes are shown in the preview (light and dark) and take effect for everyone after *Save changes*, without a rebuild or restart. *Cancel changes* discards them. *Restore default branding* and *Restore default theme configuration* fill in the defaults; they are applied when you save.

Nexora remains the name of the software: with a custom name the footer shows “Powered by Nexora”. URLs, APIs and internal identifiers never change.

## Branding

Dashboard name, network name and description, browser page title, footer text, logo, sidebar logo, login page logo and favicon. An empty sidebar or login logo uses the logo.

| Image | Formats | Maximum |
| --- | --- | --- |
| Logo, sidebar logo, login page logo | PNG, WebP, GIF, JPEG | 512 KB |
| Favicon | also ICO | 128 KB |
| Login background | PNG, WebP, GIF, JPEG | 3 MB |

The type is detected from the file's content, not its name. SVG is not accepted because it can contain scripts. Images are stored in MySQL (`branding_assets`), so they survive container updates and are part of the normal [backup](../installation/backup-restore.md). Branding images are public: the login page shows them before anyone signs in.

## Colours and themes

Primary, secondary, link and sidebar accent colours, plus separate accents for the light and dark theme, as `#RRGGBB`. They apply to buttons, links, navigation, charts and selected elements. Colours with too little contrast to a theme's background are lightened or darkened automatically. Success, warning and error colours are fixed, so a status never looks like something else.

Presets: *Nexora Default*, *Minimal Light*, *Minimal Dark*; anything else is a *Custom Network Theme*. A preset only sets colours: every user still chooses Light, Dark or System, and System stays the default.

## Sidebar

Width (narrow, default, wide), compact entries, navigation groups, collapsed by default, version, logo and the style of the active entry. Users can collapse or expand the sidebar in their own browser. On small screens the full navigation always opens as a drawer. Settings, account and sign-out cannot be hidden.

## Login page

Logo, welcome title, short description, background (default, gradient, image) and accent colour. Texts are plain text. Custom HTML, CSS or JavaScript is not supported.

## Dashboard widgets

**Dashboard → Customize** shows, hides and orders the figures and panels and switches between spacious and compact.

- **Save my layout** stores a personal layout. *Restore default* returns to the network default.
- **Save as network default** (`dashboard.manage`) applies to everyone without a personal layout.

*Recent punishments*, *AntiCheat events* and *Network performance* are hidden by default. A widget never grants access: without the permission for its data it is not shown.

## Technical notes

Settings are stored in `system_settings` (`appearance`, `dashboard.layout`), personal layouts in `dashboard_layout_preferences`. The dashboard server reads `GET /api/appearance` for each page, so colours, title and favicon are right on the first paint; open tabs are updated through the [event stream](realtime.md). Only values validated as `#RRGGBB` are written into CSS variables.
