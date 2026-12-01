import axios from 'axios';

// axios, holding its own instance.
export class CatalogApi {
  private readonly http = axios.create({ baseURL: process.env.CATALOG_URL });

  async search(term: string) {
    return this.http.get('/api/catalog/search', { params: { q: term } });
  }

  async product(sku: string) {
    return this.http.get(`/api/catalog/products/${sku}`);
  }
}
