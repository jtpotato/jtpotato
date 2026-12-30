import { strict as assert } from "node:assert";
import { test } from "node:test";
import { fallbackIdenticon, type AvatarPixels } from "../src/avatar.ts";
import type { GitHubSnapshot } from "../src/github.ts";
import { renderNeofetchSvg } from "../src/neofetch.ts";
import { SVG_WIDTH } from "../src/svg.ts";

function patternedAvatar(size = 36): AvatarPixels {
  const pixels = new Uint8Array(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    pixels[i * 3] = (i * 7) % 256;
    pixels[i * 3 + 1] = (i * 13) % 256;
    pixels[i * 3 + 2] = (i * 29) % 256;
  }
  return { size, pixels };
}

function sampleSnapshot(overrides: Partial<GitHubSnapshot> = {}): GitHubSnapshot {
  return {
    profile: {
      login: "jtpotato",
      name: "Joel Tan",
      location: "Melbourne, AU",
      blog: "https://jtpotato.com/",
      twitterUsername: "jtpotato_",
      publicRepos: 94,
      publicGists: 3,
      followers: 15,
      following: 38,
      createdAt: "2019-12-17T21:01:23Z",
    },
    repos: {
      stars: 17,
      forks: 3,
      topRepo: { name: "geofs-scripts", stars: 6 },
      topLanguage: "TypeScript",
    },
    activity: {
      contributions: 1104,
      commits: 1866,
      linesAdded: 401_237,
      linesRemoved: 100_021,
    },
    avatar: patternedAvatar(),
    ...overrides,
  };
}

function textContent(svg: string): string {
  return svg
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

test("renderNeofetchSvg renders a terminal window with a neofetch command and profile stats", () => {
  const svg = renderNeofetchSvg(sampleSnapshot());
  const text = textContent(svg);

  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, new RegExp(`<svg[^>]*width="${SVG_WIDTH}"`));
  assert.match(svg, /role="img"/);
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.match(text, /jtpotato@macbook ~ % neofetch/);
  assert.doesNotMatch(text, /jtpotato@macbook: ~/);
  assert.doesNotMatch(text, /●/);
  assert.match(text, /jtpotato@github/);
  assert.match(text, /Name: Joel Tan/);
  assert.match(text, /Location: Melbourne, AU/);
  assert.match(text, /Website: jtpotato\.com/);
  assert.match(text, /Twitter: @jtpotato_/);
  assert.match(text, /Joined: Dec 2019/);
  assert.match(text, /Repos: 94/);
  assert.match(text, /Gists: 3/);
  assert.match(text, /Followers: 15/);
  assert.match(text, /Following: 38/);
  assert.match(text, /Stars: 17/);
  assert.match(text, /Top repo: geofs-scripts ★ 6/);
  assert.match(text, /Top lang: TypeScript/);
  assert.doesNotMatch(text, /Contribs/);
  assert.match(text, /Commits: 1866/);
  assert.match(text, /Lines: \+401\.2k \/ -100k/);
  assert.doesNotMatch(svg, /[┌┐└┘│┤┼┬]/);
  assert.doesNotMatch(svg, /<script/i);
  assert.doesNotMatch(svg, /href=/i);
  assert.doesNotMatch(svg, /<path|<polyline|<circle|<line/i);
  assert.ok([...svg.matchAll(/<rect /g)].length > 500);
});

test("renderNeofetchSvg omits optional profile fields and still renders counts", () => {
  const svg = renderNeofetchSvg(
    sampleSnapshot({
      profile: {
        login: "octocat",
        publicRepos: 8,
        publicGists: 0,
        followers: 0,
        following: 0,
      },
      repos: undefined,
      activity: undefined,
      avatar: fallbackIdenticon("octocat"),
    }),
  );
  const text = textContent(svg);

  assert.match(text, /octocat@github/);
  assert.match(text, /Repos: 8/);
  assert.match(text, /Followers: 0/);
  assert.doesNotMatch(text, /Name:/);
  assert.doesNotMatch(text, /Location:/);
  assert.doesNotMatch(text, /Gists:/);
  assert.doesNotMatch(text, /Stars:/);
  assert.doesNotMatch(text, /Top repo:/);
  assert.doesNotMatch(text, /Top lang:/);
  assert.doesNotMatch(text, /Commits:/);
  assert.doesNotMatch(text, /Lines:/);
  assert.doesNotMatch(text, /Joined:/);
});

test("renderNeofetchSvg escapes untrusted profile text", () => {
  const svg = renderNeofetchSvg(
    sampleSnapshot({
      profile: {
        login: "evil",
        name: 'Bad <script> & "stuff"',
        bio: "A bio with <tags> that is much longer than the column limit allows",
        publicRepos: 1,
        publicGists: 0,
        followers: 0,
        following: 0,
      },
    }),
  );

  assert.match(svg, /Bad &lt;script&gt; &amp; &quot;stuff&quot;/);
  assert.doesNotMatch(svg, /<script>/);
  assert.match(textContent(svg), /Bio: A bio with <tags>/);
  assert.match(textContent(svg), /…/);
});
