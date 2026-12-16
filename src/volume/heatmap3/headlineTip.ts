// The heatmap's headline helpers (src/heatmapHeadlineTip.ts), as Heatmap III receives them from App.
//
// Passed in, not imported: a static import of heatmapHeadlineTip from the lazy Heatmap III chunk makes the bundler move
// the shared watchlist modules (djStory, watchlistViz, WatchlistTimeline and watchlistViz.css) out of the main chunk,
// which changes the flag-off main CSS and JS (checked on 2026-12-15 with vite build). Same reason Heatmap II receives
// WatchlistHeatmap as a prop. Type-only import here (erased).
export type HeadlineTip = Pick<typeof import('../../heatmapHeadlineTip'), 'headlineOf' | 'sectionTip'>
