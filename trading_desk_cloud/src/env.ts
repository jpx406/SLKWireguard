export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  FRED_API_KEY?: string; // optional secret: yield-curve history from FRED (without it, the US Treasury file is used)
  TV_DEV_BASE?: string; // tests only: a local stand-in for the TradingView and Treasury upstreams
  FLOW_DATA_BASE?: string; // tests only: another base for the option chains (default: Cboe delayed quotes)
  CF_VERSION_METADATA?: { id?: string; tag?: string; timestamp?: string }; // this deploy's id (wrangler.toml [version_metadata])
  ANTHROPIC_API_KEY: string;
  AGENT_ID: string;
  ENVIRONMENT_ID: string;
  VAULT_ID?: string; // vault holding the ANTHROPIC_API_KEY credential the sandbox uses for Deep Analysis (TradingAgents)
  LOGIN_PASSWORD?: string; // secret; when set, the app uses its own password login instead of Cloudflare Access
  ACCESS_TEAM_DOMAIN: string; // e.g. nesr.cloudflareaccess.com
  ACCESS_AUD: string; // Application Audience (AUD) tag from the Access application
  ANTHROPIC_BASE_URL?: string; // optional, e.g. a Cloudflare AI Gateway URL
  ANTHROPIC_WORKSPACE?: string; // workspace id for Console trace links; "default" if unset
  ALPACA_KEY_ID?: string; // secret: Alpaca market-data key (real-time quotes and bars)
  ALPACA_SECRET_KEY?: string; // secret
  ALPACA_PAPER_BASE?: string; // tests only: a local stand-in for https://paper-api.alpaca.markets (the broker mirror refuses any other host; see src/broker.ts)
  TELEGRAM_BOT_TOKEN?: string; // optional secret: alerts to Telegram (src/alerts.ts); needs TELEGRAM_CHAT_ID too
  TELEGRAM_CHAT_ID?: string; // optional secret: the chat the alerts go to
  ALERT_WEBHOOK_URL?: string; // optional secret: alerts as JSON {event, title, text, at, data} to this https URL
  QUOTE_HUB?: DurableObjectNamespace; // the live price stream hub (src/stream.ts); absent = prices are polled
  ALPACA_STREAM_BASE?: string; // tests only: mock Alpaca stream server
  ALPACA_DATA_BASE?: string; // tests only: mock Alpaca data server
  MARKET_DATA_BASE?: string; // tests only: mock market-data server
  DEV_ORIGIN?: string; // local wrangler dev only: the page's real origin (http://localhost:8787), for passkeys
  DEV_NO_AUTH?: string; // "1" only in .dev.vars for local `wrangler dev`
  DEV_CLOCK_SHIFT_SEC?: string; // tests only (.dev.vars): pretend the clock is this many seconds ahead
}
