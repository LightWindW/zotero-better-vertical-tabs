




prefs-title = Better Vertical Tabs

# Dialog: Manual Input Authors

# Dialog: All Authors in One Line

# Common Dialog Buttons

# Dialog: Help
dialog-close = Close

# Date-ISO ProgressWindow
    Updated { $updated } items, { $noDate } without date, { $skipped } skipped

# Vertical Tabs
vertical-tabs-empty = No opened PDFs
vertical-tabs-category-new = New Category
vertical-tabs-new-category-dropzone = + New Category

vertical-tabs-just-now = just now
vertical-tabs-minutes-ago = { $count } min ago
vertical-tabs-hours-ago = { $count } h ago
vertical-tabs-days-ago = { $count } days ago
vertical-tabs-category-tabs-count = { $count } tabs
vertical-tabs-expand-mode-auto = Auto-expand mode
vertical-tabs-expand-mode-manual = Manual expand mode
vertical-tabs-expand-mode-minimal = Compact mode

vertical-tabs-expand = Expand Sidebar
vertical-tabs-pin = Pin Sidebar
vertical-tabs-unpin = Unpin Sidebar
vertical-tabs-rename = Rename
vertical-tabs-delete = Delete
vertical-tabs-add-category = Add Category
vertical-tabs-add-to-new-window = Add to New Window

vertical-tabs-authors = Authors
vertical-tabs-year = Year
vertical-tabs-journal = Journal

# Vertical Tabs — Search / Buttons / Menus
vertical-tabs-search-placeholder = Search
vertical-tabs-confirm = Confirm
vertical-tabs-cancel = Cancel
vertical-tabs-show-in-library = Show in Library
vertical-tabs-show-file = Show File
vertical-tabs-show-file-failed = File not found or inaccessible
vertical-tabs-duplicate-tab = Duplicate Tab
vertical-tabs-open-reader = Open Reader
vertical-tabs-close-reader = Close Reader
vertical-tabs-close-tab = Close
vertical-tabs-close-selected-tabs = Close Selected Tabs
vertical-tabs-close-other-tabs = Close Other Tabs
vertical-tabs-extra = Extra
vertical-tabs-edit-extra = Edit Extra
vertical-tabs-card-figure-input = Capture Preview Image
vertical-tabs-card-figure-delete = Delete Preview Image
vertical-tabs-card-figure-delete-failed = Failed to delete preview image
vertical-tabs-university = University

# Save / Import Categories
vertical-tabs-save-category = Save Category
vertical-tabs-overwrite-title = Category Already Exists
vertical-tabs-overwrite-confirm = A saved category named "{ $name }" already exists. Do you want to overwrite it?
vertical-tabs-save-success = Save successful.
vertical-tabs-more-menu = More
vertical-tabs-sync-cloud = Cross-device sync
pref-vertical-tabs-sync-disabled-hint = Beta feature. Enable it manually.
pref-vertical-tabs-sync-enabled-hint = Make sure Zotero’s Advanced data storage location uses the same database on all devices, and sync the configuration folder below between devices.
vertical-tabs-sync-download = Download sync
vertical-tabs-sync-upload = Upload sync
vertical-tabs-sync-hide-icon = Hide sync icon
vertical-tabs-sync-upload-success = Upload successful
vertical-tabs-sync-download-success = Download successful
vertical-tabs-sync-upload-failed = Upload failed. Check the sync folder and try again.
vertical-tabs-sync-download-failed = Download failed. Check the sync file and try again.
vertical-tabs-sync-cloud-time = Cloud file time: { $time }
vertical-tabs-sync-no-file = No sync file yet
vertical-tabs-sync-disabled = Enable cross-device sync in Preferences first
vertical-tabs-import-category = Import Category
vertical-tabs-dissolve-window = Dissolve Window
vertical-tabs-dissolve-window-disabled-hint = Available when multiple windows are open
vertical-tabs-library-tabs-disabled-hint = Available when multiple library tabs are open
vertical-tabs-dissolve-window-confirm-title = Dissolve Window
vertical-tabs-dissolve-window-confirm-message = Permanently close this window? After closing, this window's tabs and categories will be gone and will not be restored the next time Zotero starts.
vertical-tabs-dont-ask-again = Don't ask again
vertical-tabs-delete-saved-windows = Dissolve All Saved Windows
vertical-tabs-delete-saved-windows-confirm-message = Delete all saved windows? All windows except the one that last performed an action will be permanently closed, and their tabs, categories, and window records will not be restored.
vertical-tabs-hide-native-tab-bar = Hide Native Tabs
vertical-tabs-show-native-tab-bar = Show Native Tabs
vertical-tabs-plugin-settings = Plugin Settings
vertical-tabs-update-available = New version
vertical-tabs-features = What's New
vertical-tabs-features-badge = New features
vertical-tabs-features-dialog-title = What's New
vertical-tabs-features-empty-version = No new features in this version. See the changelog for details.
vertical-tabs-features-empty = No new features yet
vertical-tabs-features-pending = (Update available)
vertical-tabs-features-loading = Fetching the latest feature notes from GitHub…
vertical-tabs-features-offline = Couldn't fetch remote data; showing local content
vertical-tabs-import-dialog-title = Import or Edit Categories
vertical-tabs-no-saved-categories = No saved categories yet. Right-click a category and select "Save Category" to create one.
vertical-tabs-apply-category = Apply
vertical-tabs-rename-saved-category = Rename
vertical-tabs-delete-saved-category = Delete
vertical-tabs-restore-warning-title = Category Restored with Warnings
vertical-tabs-restore-missing = { $count } items in the saved category no longer exist in the library and were skipped.
vertical-tabs-restore-updated = { $count } items' metadata have been updated since the category was saved.
vertical-tabs-restore-confirm-hint = The remaining valid items have been successfully restored.
vertical-tabs-drop-missing-pdf = Some dragged items have no PDF attachments. Please check.

# Help
vertical-tabs-help = Help
vertical-tabs-help-dialog-title = Better Vertical Tabs Help
vertical-tabs-help-section-1-title = 1. Tab Creation & Drag-and-Drop
vertical-tabs-help-section-1-content = Double-click an item or drag multiple selected items to the sidebar to create tabs. The plugin will automatically open the first attachment of the item.
 <img src="chrome://better-vertical-tabs/content/figs/drag-en.gif" style="max-width:100%; border-radius:6px;margin:auto;display:block;"/>
 <br/><br/>Drag-and-drop supports individual tab dragging, as well as Ctrl/Shift+click to multi-select and drag tabs to reorder or categorize them.
vertical-tabs-help-section-2-title = 2. Category Creation
vertical-tabs-help-section-2-content = Three ways to create categories:<br/>
 - ① Right-click one or more tabs and select "Add Category".<br/><img src="chrome://better-vertical-tabs/content/figs/add1-en.jpg" style="max-width:50%; border-radius:6px;margin:auto;display:block;"/><br/>
 - ② Drag one or more tabs to the "+ New Category" drop zone at the top of the sidebar.<img src="chrome://better-vertical-tabs/content/figs/add2-en.gif" style="max-width:45%; border-radius:6px;margin:auto;display:block;"/><br/>
 - ③ Click "More > Add Category" in the top-right corner to create a category, then drag tabs into it.<img src="chrome://better-vertical-tabs/content/figs/add3-en.jpg" style="max-width:40%; border-radius:6px;margin:auto;display:block;"/><br/>
vertical-tabs-help-section-3-title = 3. Save and Import Categories
vertical-tabs-help-section-3-content = If you frequently use a set of tabs, you can save the tabs in a category for later use.<br/><br/>Right-click a category title and select "Save Category" to persist the current category; use "More > Import Category" to restore saved categories.<br/><br/>On the "Import Category" page, you can also rename or delete previously saved categories.<img src="chrome://better-vertical-tabs/content/figs/import-en.jpg" style="max-width:80%; border-radius:6px;margin:auto;display:block;"/><br/>


vertical-tabs-help-section-4-title = 4. Hover Card Preview Images
vertical-tabs-help-section-4-content = Open a Zotero reader, right-click its tab, and select "Capture Preview Image" to enter screenshot mode. Select an image area to associate it with the tab's parent item and display it in the hover card.<br/><img src="chrome://better-vertical-tabs/content/figs/CardFigs.gif" style="max-width:100%; border-radius:6px;margin:auto;display:block;"/><br/><br/>The preview image remains after closing and reopening the tab. Capturing another preview image replaces the previous one. The image scales to the hover card width and has a maximum height; content beyond that height is not displayed.
vertical-tabs-help-section-5-title = 5. PDF Reader Automatic Memory Optimization
vertical-tabs-help-section-5-content = Zotero opens PDFs in sandboxed readers. The more readers are open, the more memory is consumed, which can slow down Zotero.<br/><br/>Tabs with an active PDF reader are marked with a green indicator bar on the left edge (this indicator can be disabled in Plugin Settings).<br/><br/>From the tab right-click menu, you can manually close or open the reader to free memory (this does not close the tab). The plugin also supports automatically closing readers that have been inactive for a set period; the default is 120 minutes, adjustable in Plugin Settings.<br/><br/>The plugin can also auto-close long-unused tabs, but this feature must be manually enabled in Plugin Settings.
vertical-tabs-help-section-6-title = 6. Other Settings
vertical-tabs-help-section-6-content = - "More > Hide/Show Native Tabs" allows hiding Zotero's native horizontal tab bar.<br/>- In Plugin Settings, you can enable displaying the Extra field on tabs for annotations; once enabled, the "Edit Extra" option appears in the tab right-click menu.<br/>- Plugin Settings supports enabling a frosted glass effect, though it is not supported in the reader interface.<br/>- Plugin Settings supports customizing category colors.
vertical-tabs-help-section-7-title = 7. Multi-Window & Library Tabs
vertical-tabs-help-section-7-content = In Zotero 11, the vertical sidebar is divided into an upper "Library Tabs" area and a lower "Normal Tabs" area.<br/><br/>- Drag a collection folder into the "Library Tabs" area, or right-click a collection and choose "Open in New Tab", to create a library tab. Library tabs can be reordered or moved between windows.<br/>- The context menus of tabs, library tabs, and categories include "Add to New Window". You can also drag tabs, library tabs, and entire categories directly between windows.<br/>- Zotero 11 does not restore windows closed with × on the next launch by default. Enable "Restore manually closed windows on Zotero restart" in the plugin preferences (on by default) to avoid losing tabs. To close a window permanently so it is not restored, use More → Dissolve Window from the vertical sidebar search box. You can also enable a confirmation prompt before dissolving a window, or use "Dissolve All Saved Windows" in Preferences.

# Custom tab subtitle (preferences dialog)
vertical-tabs-subtitle-dialog-title = Better Vertical Tabs — Custom tab subtitle
vertical-tabs-subtitle-hint = Drag the tags you want to display into the subtitle area above.
vertical-tabs-subtitle-hint-max-part = Up to 4 tags.
vertical-tabs-subtitle-close = Close
vertical-tabs-subtitle-restore-default = Restore defaults
vertical-tabs-subtitle-empty-hint = Drag tags here from below
vertical-tabs-subtitle-remove = Remove from subtitle
vertical-tabs-subtitle-group-authors = Authors
vertical-tabs-subtitle-group-time = Time
vertical-tabs-subtitle-group-publication = Publication
vertical-tabs-subtitle-group-title = Title
vertical-tabs-subtitle-field-first-author-last-name = First author (surname)
vertical-tabs-subtitle-field-first-author = First author
vertical-tabs-subtitle-field-all-authors = All authors
vertical-tabs-subtitle-field-last-read = Last read
vertical-tabs-subtitle-field-year = Date (year)
vertical-tabs-subtitle-field-date = Date
vertical-tabs-subtitle-field-journal-short = Journal abbreviation
vertical-tabs-subtitle-field-journal = Journal
vertical-tabs-subtitle-field-short-title = Short title
vertical-tabs-subtitle-note-venue = The journal tag also adapts to conference papers and theses: conference papers show the conference name, theses show the university name.
vertical-tabs-subtitle-note-fields = If the journal abbreviation is empty, the full journal name is used instead; if the short title is empty, the tag is not displayed.
