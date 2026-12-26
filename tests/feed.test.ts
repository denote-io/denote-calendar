import { describe, expect, it } from "vitest";
import type { PluginNetworkRequest, PluginNetworkResponse } from "@denote/plugin-sdk";
import plugin from "../src/index";
import { checkFeedAddress, feedHosts, fetchFeed, hideAddresses, hostAllowed } from "../src/feed";

const HOSTS = feedHosts(plugin.manifest);
const reply = (status: number, body = "", headers: Record<string, string> = {}): PluginNetworkResponse => ({
  status, headers, body,
});
const FEED = "https://calendar.google.com/calendar/ical/synthetic-token/basic.ics";

function network(respond: (request: PluginNetworkRequest) => PluginNetworkResponse) {
  const requests: PluginNetworkRequest[] = [];
  return {
    requests,
    request: async (request: PluginNetworkRequest) => {
      requests.push(request);
      return respond(request);
    },
  };
}

describe("feed address", () => {
  it("takes its hosts from the manifest", () => {
    expect(HOSTS).toEqual([
      "calendar.google.com", "*.icloud.com", "outlook.office365.com", "outlook.live.com",
      "*.fastmail.com", "*.proton.me", "*.nextcloud.com", "*.ts.net",
    ]);
  });

  it("matches exact hosts and subdomains of wildcard hosts only", () => {
    expect(hostAllowed("calendar.google.com", HOSTS)).toBe(true);
    expect(hostAllowed("Calendar.Google.COM", HOSTS)).toBe(true);
    expect(hostAllowed("evil.calendar.google.com", HOSTS)).toBe(false);
    expect(hostAllowed("google.com", HOSTS)).toBe(false);
    expect(hostAllowed("p12-caldav.icloud.com", HOSTS)).toBe(true);
    expect(hostAllowed("icloud.com", HOSTS)).toBe(false);
    expect(hostAllowed("noticloud.com", HOSTS)).toBe(false);
    expect(hostAllowed("icloud.com.example.test", HOSTS)).toBe(false);
    expect(hostAllowed("box.tailnet-name.ts.net", HOSTS)).toBe(true);
  });

  it("accepts https and webcal addresses on allowed hosts", () => {
    expect(checkFeedAddress(`  ${FEED}#fragment \n`, HOSTS)).toEqual({ ok: true, url: FEED, host: "calendar.google.com" });
    expect(checkFeedAddress(FEED.replace("https://", "webcal://"), HOSTS)).toEqual({
      ok: true, url: FEED, host: "calendar.google.com",
    });
    expect(checkFeedAddress("WEBCAL://p12-caldav.icloud.com/published/2/synthetic", HOSTS)).toMatchObject({
      ok: true, url: "https://p12-caldav.icloud.com/published/2/synthetic",
    });
  });

  it("says what to change without repeating the address", () => {
    const message = (input: string) => {
      const result = checkFeedAddress(input, HOSTS);
      if (result.ok) throw new Error("Expected a refusal");
      expect(result.message).not.toContain("synthetic-token");
      return result.message;
    };
    expect(message("   ")).toMatch(/^No calendar feed is set\. Paste the secret iCalendar address/);
    expect(message("calendar ical synthetic-token")).toMatch(/is not a valid address/);
    expect(message(FEED.replace("https://", "http://"))).toMatch(/must start with https:\/\/ or webcal:\/\/, not http:\/\//);
    expect(message("ftp://calendar.google.com/synthetic-token")).toMatch(/not ftp:\/\//);
    expect(message("https://calendar.example.test/synthetic-token.ics")).toBe(
      "The calendar feed host calendar.example.test is not supported. Use a feed address on one of these hosts: calendar.google.com, *.icloud.com, outlook.office365.com, outlook.live.com, *.fastmail.com, *.proton.me, *.nextcloud.com, *.ts.net.",
    );
  });

  it("hides addresses and the feed path in text from the host", () => {
    expect(hideAddresses(`Plugin is not allowed to access ${FEED} (denied)`)).toBe(
      "Plugin is not allowed to access [address hidden] (denied)",
    );
    expect(hideAddresses("GET /calendar/ical/synthetic-token/basic.ics failed", FEED)).toBe("GET [address hidden] failed");
    expect(hideAddresses("timeout", FEED)).toBe("timeout");
  });
});

describe("feed request", () => {
  it("returns the body of a successful answer", async () => {
    const fake = network(() => reply(200, "BEGIN:VCALENDAR"));
    await expect(fetchFeed(fake, FEED, HOSTS)).resolves.toBe("BEGIN:VCALENDAR");
    expect(fake.requests).toEqual([
      { url: FEED, method: "GET", headers: { Accept: "text/calendar, text/plain;q=0.8, */*;q=0.1" } },
    ]);
  });

  it("follows a redirect to an allowed https host only", async () => {
    const moved = "https://p12-caldav.icloud.com/published/2/synthetic";
    const allowed = network(({ url }) => (url === FEED ? reply(302, "", { Location: moved }) : reply(200, "moved")));
    await expect(fetchFeed(allowed, FEED, HOSTS)).resolves.toBe("moved");
    expect(allowed.requests.map(({ url }) => url)).toEqual([FEED, moved]);

    const relative = network(({ url }) =>
      url === FEED ? reply(301, "", { location: "/calendar/ical/other/basic.ics" }) : reply(200, "relative"),
    );
    await expect(fetchFeed(relative, FEED, HOSTS)).resolves.toBe("relative");
    expect(relative.requests[1]?.url).toBe("https://calendar.google.com/calendar/ical/other/basic.ics");

    for (const location of ["https://accounts.example.test/login?next=synthetic-token", "http://calendar.google.com/plain"]) {
      const refused = network(() => reply(302, "", { location }));
      const error = await fetchFeed(refused, FEED, HOSTS).catch((caught: Error) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/^The calendar feed redirects to (accounts\.example\.test|calendar\.google\.com), which this plugin may not contact\./);
      expect((error as Error).message).not.toContain("synthetic-token");
      expect(refused.requests).toHaveLength(1);
    }

    const loop = network(() => reply(302, "", { location: FEED }));
    await expect(fetchFeed(loop, FEED, HOSTS)).rejects.toThrow(/redirects more than 3 times/);
    expect(loop.requests).toHaveLength(4);
    const blank = network(() => reply(302));
    await expect(fetchFeed(blank, FEED, HOSTS)).rejects.toThrow(/redirects to an unknown address/);
  });

  it("explains error statuses and failed requests without the address", async () => {
    const status = (code: number) => fetchFeed(network(() => reply(code)), FEED, HOSTS);
    await expect(status(403)).rejects.toThrow(/refused the feed address \(HTTP 403\)/);
    await expect(status(404)).rejects.toThrow(/was not found \(HTTP 404\)/);
    await expect(status(429)).rejects.toThrow(/limiting requests \(HTTP 429\)/);
    await expect(status(503)).rejects.toThrow(/failed \(HTTP 503\)/);
    await expect(status(418)).rejects.toThrow(/answered with HTTP 418/);
    const failing = {
      request: async ({ url }: PluginNetworkRequest): Promise<PluginNetworkResponse> => {
        throw new Error(`error sending request for url (${url}): connection reset`);
      },
    };
    await expect(fetchFeed(failing, FEED, HOSTS)).rejects.toThrow(
      "The calendar feed could not be fetched: error sending request for url ([address hidden]): connection reset",
    );
  });
});
