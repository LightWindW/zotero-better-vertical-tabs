# Zotero Better Vertical Tabs

[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)

A vertical tabs extension for [Zotero](https://www.zotero.org/).

[English](./README.md) | [简体中文](./doc/README-zhCN.md) | [Español](./doc/README-esES.md)

<img src=".\doc\figs\logo.jpg" />

A vertical tabs plugin for both the Zotero main window and the PDF reader.

This plugin helps you manage open tabs through a vertical sidebar, making it faster to locate tabs, switch views, and organize tabs into categories.

---

# 🧩 Features

## 1️⃣ Main Window

After installing the plugin, a vertical tabs sidebar (VT) appears on the left side of the main window. It automatically expands when you hover over it and collapses when you move the cursor away.

<img src=".\doc\figs\VT.gif" />

The main window VT currently supports:

1. **Tab Synchronization**: Keeps in sync with Zotero's native tab bar; attachments display their parent item icon.

2. **Hover Detail Card**: Shows detailed item information when hovering over a tab.

   **Hover Card Preview Image**:

   In a Zotero reader, right-click the tab and select **"Capture Preview Image"** to enter screenshot mode. Select an image area to associate it with the tab's parent item and display it in the hover card.

   <img src=".\doc\figs\CardFigs.gif" />

   - The preview image remains after closing and reopening the tab.
   - Capturing another preview image replaces the previous one.
   - The image scales to the hover card width and is subject to a maximum height.
   - Content beyond the maximum height is not displayed in the hover card.

3. **Tab Search**: Quickly filter open tabs via the search box at the top.

4. **Drag & Drop**: Drag tabs to reorder or categorize them; entire categories can also be dragged. Use **Ctrl/Shift+click** to multi-select tabs for batch drag-and-drop. In Zotero 11 multi-window mode, tabs, library tabs, and entire categories can also be dragged between windows.

5. **Save & Import Categories**: Save frequently used categories locally and import them with one click when needed.

   <img src=".\doc\figs\Category.jpg" />

## 2️⃣ Category Creation

The plugin provides three ways to create categories, making it easy to organize tabs by project, topic, or reading plan:

- **① Right-Click Menu**: Select one or more tabs, right-click → "Add Category".

  <img src=".\doc\figs\add1.jpg" width="300" />

- **② Drag to "+ New Category" Drop Zone**: Drag tabs to the dashed box at the top of the sidebar and release to create a new category.

  <img src=".\doc\figs\add2.gif" width="300" />

- **③ More Menu**: Click "More" → "Add Category" in the top-right corner to create an empty category, then drag tabs into it.

  <img src=".\doc\figs\add3.jpg" width="300" />

## 3️⃣ Expand Modes

The "More" menu offers three sidebar expand modes to suit different workflows:

| Mode        | Behavior                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| **Auto**    | Automatically expands on hover, collapses on mouse leave — ideal for quickly browsing tabs                  |
| **Manual**  | Hover does not expand; click the Pin button to expand. Stays expanded until the Pin button is clicked again |
| **Minimal** | Same as Manual, but the collapsed strip shrinks to a 20px icon-only bar, for minimal visual distraction     |

Mode changes take effect immediately across all windows.

## 4️⃣ PDF Reader Management

Zotero runs PDF readers in isolated sandboxes. The more readers are open, the more memory is consumed. This plugin provides the following tools to manage reader resources:

- **Green Highlight Indicator**: Tabs with an open PDF reader display a green vertical bar on the far left — recognizable at a glance (can be disabled in Preferences).

- **Manual Reader Close/Open**: Right-click a tab → "Close Reader" / "Open Reader" to instantly free memory — without affecting the tab itself.

- **Auto-Close Idle Readers**: Enabled by default. The plugin automatically closes PDF readers that have not been read for a specified number of minutes. Default is 120 minutes, adjustable in Preferences.

## 5️⃣ Auto-Close Idle Tabs

To prevent tab clutter from long-unread tabs, the plugin can automatically close tabs that have not been read for a specified number of days.

- **Disabled by default**: Must be manually enabled in Preferences.
- A configurable day threshold — tabs unread beyond this limit are automatically closed.
- Tabs inside categories are protected from automatic closure by default because they are commonly used and categories can be collapsed. This protection can be disabled.

## 6️⃣ Custom Subtitles

Click **"Custom Subtitle"** in Preferences to customize the subtitle displayed below each tab title. Apply and reorder tags by dragging — intuitive and convenient.

<img src=".\doc\figs\custom-subtitle.jpg" width="700" />

The current default subtitle is **"Last read time" + "First author (surname)" + "Journal abbreviation"**.

## 7️⃣ Cross-Device Tab Sync (Beta)

Keep your reading workspace consistent across devices by syncing a configuration folder through a third-party cloud drive. Sync includes open tabs, categories and their order, saved categories, and hover-card preview images.

**Setup:**

1. Make sure every device uses the same Zotero library database so item IDs match. Signing in to the same Zotero account alone does not guarantee this.
2. On each device, open the plugin preferences → **Cross-Device Sync** and enable **Enable cross-device tab sync**. This beta feature is off by default.
3. Click **Configuration folder location** and choose a folder managed by your cloud drive. Make sure every device syncs the same `BetterVerticalTabsSync` folder. By default, it is created under your system Documents folder. When you change its location, the plugin moves the existing folder and its contents to the selected location.
4. Choose whether to sync uncategorized tabs and saved categories. Both options are enabled by default.

**How syncing works:**

- Local tab or category changes are uploaded after **30 seconds** without further changes. Pending changes are also uploaded when Zotero shuts down normally.
- The plugin checks for updates at startup and when the Zotero window regains focus. It also uses file-change notifications and a low-frequency check to detect changes from other devices.
- Click the **cloud icon** at the top of the sidebar to manually **Upload sync** or **Download sync**, and to view the sync file's last update time.
- Changes are merged record by record. Changes to different tabs are kept where possible; when the same record changes on multiple devices, the newer change wins. Multiple open tabs for the same Zotero item are treated as one synced tab.

The sync folder contains `BVT-vertical-tabs-sync.json` and the `Tab preview figs` image folder. Sync the entire folder. File transfer between devices is handled by your cloud-drive client, so sync speed depends on that service.

## 8️⃣ Zotero 11 Multi-Window & Library Tabs

In Zotero 11, the vertical sidebar is split into an upper **Library Tabs** area and a lower **Normal Tabs** area.

- **Open Libraries as Tabs**: Drag a collection folder into the **Library Tabs** area, or right-click a collection and choose **"Open in New Tab"**, to open it as a library tab.
- **Manage Library Tabs**: Reorder library tabs in the sidebar or move them between windows.
- **Add to New Window**: Tabs, library tabs, and categories can be sent to a new window from their right-click menus (**"Add to New Window"**).
- **Drag Across Windows**: Drag tabs, library tabs, and entire categories between Zotero windows, with a smoother and more intuitive drag experience in the sidebar.
- **Restore Windows Closed with ×**: Zotero does not restore windows closed with the × button on the next launch. Turn on **Restore manually closed windows on Zotero restart** in Preferences (on by default) so those windows and their tabs are restored when Zotero starts again.
- **Dissolve Window Permanently**: To close a window so it is never restored, use **More → Dissolve Window**. To require a confirmation prompt first, turn on **Show confirmation before dissolving a window** in Preferences. **Dissolve All Saved Windows** in Preferences permanently closes all saved windows except the last active one.

## 9️⃣ Preferences

The plugin provides the following preferences (`Edit` → `Preferences` → `Better Vertical Tabs`):

- **Custom Tab Height**: Adjust the display height of individual tab items in VT.
- **Expand Mode**: Switch between Auto / Manual / Minimal modes.
- **Enable Blur Effect**: Use a frosted-glass background for popups/hover cards; disable it if your environment does not support `backdrop-filter` or based on personal preference.
- **Enable Embedded Auto-Expand**: When enabled, hovering over the top of the sidebar expands it in embedded mode instead of floating mode.
- **Enable Sidebar Expand/Collapse Animation**: Apply animations when expanding or collapsing the sidebar. Disable it if the animation is too laggy; this does not affect automatic expansion animation in floating mode.
- **PDF Reader Highlight Indicator**: Show a green indicator bar on tabs with an open PDF reader; can be disabled.
- **Auto-Close Idle Readers**: When enabled, PDF readers idle for more than X minutes are automatically closed.
- **Auto-Close Idle Tabs**: When enabled, tabs idle for more than X days are automatically closed; disabled by default.
- **Hide Native Tab Bar**: Hide Zotero's native horizontal tab bar; enabled by default. You can show it again from this preference.
- **Restore manually closed windows on Zotero restart**: Enabled by default. Restores windows closed with × the next time Zotero starts.
- **Show confirmation before dissolving a window**: Show a confirmation prompt before permanently closing the current window with "More → Dissolve Window".
- **Dissolve All Saved Windows**: Permanently close all saved windows except the last active one.

---

# 🚀 Installation

1. Download the `.xpi` plugin file from the Release page.
2. Open Zotero and click `Tools` → `Plugins` in the top menu bar.
3. Click the gear icon in the top-right corner → `Install Plugin From File`.
4. Select the downloaded `.xpi` file and install it.
5. Restart Zotero for the plugin to take effect.

---

# ⚠️ Known Issues

1. Currently, VT only synchronizes tab order from the Zotero native tab bar in one direction: dragging tabs in the native tab bar will not sync their order to VT, which may cause inconsistencies. It is recommended to manage tab order using VT, or enable **Hide Native Tab Bar** in Preferences to show only the vertical tab bar.

---

# 📄 License

This project is open source under the [AGPL-3.0-or-later](./LICENSE) license.
