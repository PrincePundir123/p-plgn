import type { PlatformId } from "../types/schema.js";
import type { PlatformConnector } from "./base.js";
import { BlueskyConnector } from "./bluesky.js";
import { GitHubConnector } from "./github.js";
import { GitLabConnector } from "./gitlab.js";
import { HackerNewsConnector } from "./hackernews.js";
import { RedditConnector } from "./reddit.js";
import { StackExchangeConnector } from "./stackexchange.js";
import { WebAggregatorConnector } from "./webAggregator.js";
import { YouTubeConnector } from "./youtube.js";

export function createDefaultConnectors(): Map<PlatformId, PlatformConnector> {
  const list: PlatformConnector[] = [
    new GitHubConnector(),
    new GitLabConnector(),
    new YouTubeConnector(),
    new HackerNewsConnector(),
    new RedditConnector(),
    new BlueskyConnector(),
    new StackExchangeConnector(),
    new WebAggregatorConnector(),
  ];
  return new Map(list.map((c) => [c.platform, c]));
}
