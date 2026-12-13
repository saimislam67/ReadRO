class SourceAdapter {
  constructor(definition, { request = null } = {}) {
    this.definition = definition;
    this.request = request || require("./http").fetchProvider;
  }
  isConfigured() {
    return !this.definition.requiredEnv || Boolean(process.env[this.definition.requiredEnv]);
  }
  async testConnection() { throw new Error("Provider connection test is not implemented"); }
  async fetchRecords() { throw new Error("Provider catalogue fetch is not implemented"); }
}
module.exports = { SourceAdapter };
