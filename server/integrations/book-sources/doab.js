const { XMLParser } = require("fast-xml-parser");
const { SourceAdapter } = require("../adapter-interface");
const { normalizeBook } = require("../normalizer");

const HOSTS = ["directory.doabooks.org"];
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true
});

function array(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function values(value) {
  return array(value).map((item) => {
    if (typeof item === "string" || typeof item === "number") return String(item);
    return typeof item?.["#text"] === "string" ? item["#text"] : "";
  }).filter(Boolean);
}

function parseOai(xml) {
  let data;
  try {
    data = parser.parse(xml);
  } catch {
    throw new Error("DOAB returned an invalid OAI-PMH response.");
  }
  const root = data["OAI-PMH"];
  if (!root) throw new Error("DOAB response is not an OAI-PMH feed.");
  const providerError = array(root.error)[0];
  if (providerError) throw new Error(`DOAB OAI-PMH error: ${providerError["@code"] || "provider error"}`);
  return root;
}

class DoabAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "doab",
      name: "Directory of Open Access Books",
      type: "book",
      mode: "oai-pmh",
      metadataOnly: true,
      attribution: "Directory of Open Access Books"
    }, options);
  }

  async testConnection() {
    const url = new URL("https://directory.doabooks.org/oai/request");
    url.searchParams.set("verb", "Identify");
    const xml = await this.request("DOAB", url.toString(), {
      allowedHosts: HOSTS,
      responseType: "text",
      minIntervalMs: 1000
    });
    if (!parseOai(xml).Identify) throw new Error("DOAB OAI-PMH Identify response is missing.");
    return true;
  }

  async fetchRecords({ limit = 20, cursor } = {}) {
    const url = new URL("https://directory.doabooks.org/oai/request");
    if (cursor) {
      url.searchParams.set("verb", "ListRecords");
      url.searchParams.set("resumptionToken", cursor);
    } else {
      url.searchParams.set("verb", "ListRecords");
      url.searchParams.set("metadataPrefix", "oai_dc");
    }
    const xml = await this.request("DOAB", url.toString(), {
      allowedHosts: HOSTS,
      responseType: "text",
      minIntervalMs: 1000
    });
    const root = parseOai(xml);
    const listRecords = root.ListRecords;
    if (!listRecords) return { records: [], nextCursor: null };
    const records = array(listRecords.record).map((record) => {
      const metadata = record.metadata?.oai_dc?.dc || record.metadata?.dc || {};
      const identifiers = values(metadata.identifier);
      const sourceUrl = identifiers.find((identifier) => /^https:\/\/directory\.doabooks\.org\/(?:handle|items)\//i.test(identifier));
      const isbn = identifiers.find((identifier) => /\b(?:ISBN[:\s-]*)?(?:97[89])?\d{9}[\dXx]\b/i.test(identifier));
      const sourceIdentifier = values(record.header?.identifier)[0] || sourceUrl;
      return normalizeBook({
        title: values(metadata.title)[0],
        author: values(metadata.creator).join(", "),
        description: values(metadata.description).join(" "),
        genre: values(metadata.subject).slice(0, 3).join(", "),
        language: values(metadata.language)[0],
        publisher: values(metadata.publisher)[0],
        isbn,
        source_identifier: sourceIdentifier,
        source_url: sourceUrl,
        license: values(metadata.rights).join("; ") || "DOAB metadata; verify the individual book licence before re-use"
      }, { allowedHosts: HOSTS });
    }).filter(Boolean);
    const token = listRecords.resumptionToken;
    const nextCursor = typeof token === "string" ? token : token?.["#text"] || null;
    return { records, nextCursor };
  }
}

module.exports = { DoabAdapter, parseOai };
