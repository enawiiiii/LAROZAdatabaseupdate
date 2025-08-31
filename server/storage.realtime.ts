import { 
  type Product, 
  type InsertProduct, 
  type ProductInventory, 
  type InsertProductInventory,
  type Sale,
  type InsertSale,
  type SaleItem,
  type InsertSaleItem,
  type Return,
  type InsertReturn,
  type ReturnItem,
  type InsertReturnItem,
  type Expense,
  type InsertExpense,
  type Purchase,
  type InsertPurchase,
  type ProductWithInventory,
  type SaleWithItems,
  type ReturnWithItems,
} from "@shared/schema";
import { rtdb } from "./firebase";
import { IStorage } from "./storage";

export class RealtimeStorage implements IStorage {
  // ----------------------- Helpers -----------------------
  private invKey(color?: string | null, size?: string | null) {
    return `${color ?? ""}_${size ?? ""}`.replace(/[^\w-]/g, "_");
  }

  private async listFrom(path: string) {
    const snap = await rtdb.ref(path).once("value");
    const val = snap.val() || {};
    return Object.entries(val).map(([id, v]: any) => ({ id, ...v }));
  }

  // ----------------------- Products -----------------------
  async getProducts(): Promise<ProductWithInventory[]> {
    const productsSnapshot = await rtdb.ref("products").once("value");
    const productsData = productsSnapshot.val() || {};

    const productsWithInventory = await Promise.all(
      Object.entries(productsData).map(async ([id, product]: [string, any]) => {
        const inventory = await this.getProductInventory(id);
        const totalQuantity = inventory.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
        let status: 'in-stock' | 'low-stock' | 'out-of-stock' = 'in-stock';

        if (totalQuantity === 0) status = 'out-of-stock';
        else if (totalQuantity < 10) status = 'low-stock';

        return {
          ...product,
          id,
          inventory,
          totalQuantity,
          status,
        } as ProductWithInventory;
      })
    );

    return productsWithInventory;
  }

  async getProductById(id: string): Promise<ProductWithInventory | undefined> {
    const productSnapshot = await rtdb.ref(`products/${id}`).once("value");
    const product = productSnapshot.val();
    if (!product) return undefined;

    const inventory = await this.getProductInventory(id);
    const totalQuantity = inventory.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
    let status: 'in-stock' | 'low-stock' | 'out-of-stock' = 'in-stock';

    if (totalQuantity === 0) status = 'out-of-stock';
    else if (totalQuantity < 10) status = 'low-stock';

    return {
      ...product,
      id,
      inventory,
      totalQuantity,
      status,
    } as ProductWithInventory;
  }

  async getProductByModelNumber(modelNumber: string): Promise<Product | undefined> {
    const productsSnapshot = await rtdb
      .ref("products")
      .orderByChild("modelNumber")
      .equalTo(modelNumber)
      .once("value");
    const productsData = productsSnapshot.val();
    if (!productsData) return undefined;

    const productId = Object.keys(productsData)[0];
    return { ...productsData[productId], id: productId } as Product;
  }

  async createProduct(product: InsertProduct): Promise<Product> {
    const productRef = rtdb.ref("products").push();
    const productId = productRef.key!;

    const newProduct: Product = {
      ...product,
      id: productId,
      imageUrl: product.imageUrl || null,
      specifications: product.specifications || null,
      createdAt: new Date(Date.now()),
    };

    await productRef.set(newProduct);
    return newProduct;
  }

  async updateProduct(id: string, product: Partial<InsertProduct>): Promise<Product | undefined> {
    const productRef = rtdb.ref(`products/${id}`);
    const snapshot = await productRef.once("value");
    const existingProduct = snapshot.val();
    if (!existingProduct) return undefined;

    const updatedProduct = { ...existingProduct, ...product };
    await productRef.set(updatedProduct);
    return updatedProduct as Product;
  }

  async deleteProduct(id: string): Promise<boolean> {
    try {
      await rtdb.ref().update({
        [`products/${id}`]: null,
        [`product_inventory/${id}`]: null,
      });
      return true;
    } catch {
      return false;
    }
  }

  // ----------------------- Inventory -----------------------
  async getProductInventory(productId: string): Promise<ProductInventory[]> {
    const inventorySnapshot = await rtdb.ref(`product_inventory/${productId}`).once("value");
    const inventoryData = inventorySnapshot.val() || {};
    return Object.entries(inventoryData).map(([id, item]: [string, any]) => ({
      ...item,
      id,
    })) as ProductInventory[];
  }

  async updateInventory(productId: string, color: string, size: string, quantity: number): Promise<ProductInventory> {
    const inventoryRef = rtdb.ref(`product_inventory/${productId}`);
    const snapshot = await inventoryRef.once("value");
    const inventoryData = snapshot.val() || {};

    const existingKey = Object.keys(inventoryData).find(
      key => inventoryData[key].color === color && inventoryData[key].size === size
    );

    if (existingKey) {
      const updatedItem = { ...inventoryData[existingKey], quantity };
      await inventoryRef.child(existingKey).set(updatedItem);
      return { ...updatedItem, id: existingKey } as ProductInventory;
    } else {
      const key = this.invKey(color, size);
      const newRef = inventoryRef.child(key);
      const newItem: ProductInventory = {
        id: key,
        productId,
        color,
        size,
        quantity,
      };
      await newRef.set(newItem);
      return newItem;
    }
  }

  async bulkUpdateInventory(inventoryItems: (InsertProductInventory & { productId: string })[]): Promise<ProductInventory[]> {
    const results: ProductInventory[] = [];

    for (const item of inventoryItems) {
      const key = this.invKey(item.color, item.size);
      const ref = rtdb.ref(`product_inventory/${item.productId}/${key}`);
      await ref.transaction((curr: any) => {
        const base = curr ?? { id: key, productId: item.productId, color: item.color, size: item.size, quantity: 0 };
        return { ...base, quantity: (Number(base.quantity) || 0) + (Number(item.quantity) || 0) };
      });
      const s = await ref.once("value");
      results.push({ ...s.val(), id: key } as ProductInventory);
    }

    return results;
  }

  async deleteProductInventory(productId: string): Promise<boolean> {
    try {
      await rtdb.ref(`product_inventory/${productId}`).remove();
      return true;
    } catch {
      return false;
    }
  }

  // ----------------------- Sales -----------------------
  async getSales(): Promise<SaleWithItems[]> {
    const salesData = await this.listFrom("sales");

    const salesWithItems = await Promise.all(
      salesData.map(async (sale: any) => {
        const itemsSnap = await rtdb.ref(`sale_items/${sale.id}`).once("value");
        const itemsData = itemsSnap.val() || {};
        const items = await Promise.all(
          Object.entries(itemsData).map(async ([itemId, item]: [string, any]) => {
            const productSnapshot = await rtdb.ref(`products/${item.productId}`).once("value");
            const product = productSnapshot.val();
            return { ...item, id: itemId, product };
          })
        );
        return { ...sale, items } as SaleWithItems;
      })
    );

    return salesWithItems;
  }

  async getSaleById(id: string): Promise<SaleWithItems | undefined> {
    const saleSnapshot = await rtdb.ref(`sales/${id}`).once("value");
    const sale = saleSnapshot.val();
    if (!sale) return undefined;

    const itemsSnapshot = await rtdb.ref(`sale_items/${id}`).once("value");
    const itemsData = itemsSnapshot.val() || {};
    const items = await Promise.all(
      Object.entries(itemsData).map(async ([itemId, item]: [string, any]) => {
        const productSnapshot = await rtdb.ref(`products/${item.productId}`).once("value");
        const product = productSnapshot.val();
        return { ...item, id: itemId, product };
      })
    );

    return { ...sale, id, items } as SaleWithItems;
  }

  async createSale(sale: InsertSale, items: InsertSaleItem[]): Promise<SaleWithItems> {
    const saleRef = rtdb.ref("sales").push();
    const saleId = saleRef.key!;

    // Validate availability
    for (const item of items) {
      const invSnap = await rtdb.ref(`product_inventory/${item.productId}`).once("value");
      const invData = invSnap.val() || {};
      const invKey = Object.keys(invData).find(k => invData[k].color === item.color && invData[k].size === item.size);
      const have = invKey ? Number(invData[invKey].quantity) || 0 : 0;
      if (have < (Number(item.quantity) || 0)) {
        throw new Error(`Insufficient inventory for product ${item.productId}, color ${item.color}, size ${item.size}`);
      }
    }

    const invoiceNumber = `INV-${Date.now()}-${saleId.slice(-6)}`;
    const newSale: Sale = {
      ...sale,
      id: saleId,
      invoiceNumber,
      trackingNumber: sale.trackingNumber || null,
      fees: sale.fees || "0",
      createdAt: new Date(Date.now()),
    };

    const updates: Record<string, any> = {};
    updates[`sales/${saleId}`] = newSale;

    const saleItemsWithProducts: any[] = [];

    for (const item of items) {
      const saleItemRef = rtdb.ref(`sale_items/${saleId}`).push();
      const saleItemId = saleItemRef.key!;
      const saleItem: SaleItem = { ...item, id: saleItemId, saleId };
      updates[`sale_items/${saleId}/${saleItemId}`] = saleItem;

      const productSnapshot = await rtdb.ref(`products/${item.productId}`).once("value");
      const product = productSnapshot.val();
      saleItemsWithProducts.push({ ...saleItem, product });

      // Decrement inventory via transaction
      const key = this.invKey(item.color, item.size);
      const qtyRef = rtdb.ref(`product_inventory/${item.productId}/${key}/quantity`);
      await qtyRef.transaction((q: number | null) => {
        const curr = Number(q) || 0;
        const next = curr - (Number(item.quantity) || 0);
        if (next < 0) return curr;
        return next;
      });
    }

    await rtdb.ref().update(updates);

    return { ...newSale, items: saleItemsWithProducts } as SaleWithItems;
  }

  async getSalesByDateRange(startDate: Date, endDate: Date): Promise<SaleWithItems[]> {
    const sales = await this.getSales();
    return sales.filter(sale => {
      const d = new Date(sale.createdAt);
      return d >= startDate && d <= endDate;
    });
  }

  // ----------------------- Returns -----------------------
  async getReturns(): Promise<ReturnWithItems[]> {
    const returnsData = await this.listFrom("returns");

    const returnsWithItems = await Promise.all(
      returnsData.map(async (ret: any) => {
        const itemsSnap = await rtdb.ref(`return_items/${ret.id}`).once("value");
        const itemsData = itemsSnap.val() || {};
        const items = await Promise.all(
          Object.entries(itemsData).map(async ([itemId, item]: [string, any]) => {
            const productSnapshot = await rtdb.ref(`products/${item.productId}`).once("value");
            const product = productSnapshot.val();
            return { ...item, id: itemId, product };
          })
        );
        const originalSaleSnap = ret.originalSaleId ? await rtdb.ref(`sales/${ret.originalSaleId}`).once("value") : null;
        const originalSale = originalSaleSnap?.val() ?? null;
        return { ...ret, items, originalSale } as ReturnWithItems;
      })
    );

    return returnsWithItems;
  }

  async getReturnById(id: string): Promise<ReturnWithItems | undefined> {
    const returnSnapshot = await rtdb.ref(`returns/${id}`).once("value");
    const returnData = returnSnapshot.val();
    if (!returnData) return undefined;

    const itemsSnapshot = await rtdb.ref(`return_items/${id}`).once("value");
    const itemsData = itemsSnapshot.val() || {};
    const items = await Promise.all(
      Object.entries(itemsData).map(async ([itemId, item]: [string, any]) => {
        const productSnapshot = await rtdb.ref(`products/${item.productId}`).once("value");
        const product = productSnapshot.val();
        return { ...item, id: itemId, product };
      })
    );

    const originalSaleSnapshot = returnData.originalSaleId
      ? await rtdb.ref(`sales/${returnData.originalSaleId}`).once("value")
      : null;
    const originalSale = originalSaleSnapshot?.val() ?? null;

    return { ...returnData, id, items, originalSale } as ReturnWithItems;
  }

  async createReturn(insertReturn: InsertReturn, items: InsertReturnItem[]): Promise<ReturnWithItems> {
    const returnRef = rtdb.ref("returns").push();
    const returnId = returnRef.key!;

    const returnData: Return = {
      ...insertReturn,
      id: returnId,
      exchangeType: insertReturn.exchangeType || null,
      newProductId: insertReturn.newProductId || null,
      newColor: insertReturn.newColor || null,
      newSize: insertReturn.newSize || null,
      refundAmount: insertReturn.refundAmount || "0",
      createdAt: new Date(Date.now()),
    };

    const updates: Record<string, any> = {};
    updates[`returns/${returnId}`] = returnData;

    const returnItemsWithProducts: any[] = [];

    for (const item of items) {
      const returnItemRef = rtdb.ref(`return_items/${returnId}`).push();
      const returnItemId = returnItemRef.key!;
      const returnItem: ReturnItem = { ...item, id: returnItemId, returnId };
      updates[`return_items/${returnId}/${returnItemId}`] = returnItem;

      const productSnapshot = await rtdb.ref(`products/${item.productId}`).once("value");
      const product = productSnapshot.val();
      returnItemsWithProducts.push({ ...returnItem, product });

      const t = (returnData.returnType || "").toLowerCase();

      // refund: add back to original
      if (t === "refund") {
        await this.incrementInventory(item.productId, item.color, item.size, item.quantity, updates);
      }

      // exchange
      if (t === "exchange") {
        const exType = (returnData.exchangeType || "").toLowerCase();
        if (exType === "product-to-product") {
          await this.incrementInventory(item.productId, item.color, item.size, item.quantity, updates);
          if (returnData.newProductId && returnData.newColor && returnData.newSize) {
            await this.decrementInventory(returnData.newProductId, returnData.newColor, returnData.newSize, item.quantity, updates);
          }
        } else if (exType === "color-change") {
          await this.incrementInventory(item.productId, item.color, item.size, item.quantity, updates);
          if (returnData.newColor) {
            await this.decrementInventory(item.productId, returnData.newColor, item.size, item.quantity, updates);
          }
        } else if (exType === "size-change") {
          await this.incrementInventory(item.productId, item.color, item.size, item.quantity, updates);
          if (returnData.newSize) {
            await this.decrementInventory(item.productId, item.color, returnData.newSize, item.quantity, updates);
          }
        } else {
          // default: restock original
          await this.incrementInventory(item.productId, item.color, item.size, item.quantity, updates);
        }
      }
    }

    await rtdb.ref().update(updates);

    const originalSaleSnapshot = insertReturn.originalSaleId
      ? await rtdb.ref(`sales/${insertReturn.originalSaleId}`).once("value")
      : null;
    const originalSale = originalSaleSnapshot?.val() ?? null;

    return { ...returnData, items: returnItemsWithProducts, originalSale } as ReturnWithItems;
  }

  private async incrementInventory(productId: string, color: string, size: string, quantity: number, _updates: Record<string, any>) {
    const invSnap = await rtdb.ref(`product_inventory/${productId}`).once("value");
    const invData = invSnap.val() || {};
    const key = Object.keys(invData).find(k => invData[k].color === color && invData[k].size === size) || this.invKey(color, size);

    if (!invData[key]) {
      await rtdb.ref(`product_inventory/${productId}/${key}`).set({ id: key, productId, color, size, quantity: 0 });
    }
    const qRef = rtdb.ref(`product_inventory/${productId}/${key}/quantity`);
    await qRef.transaction((q: number | null) => (Number(q) || 0) + (Number(quantity) || 0));
  }

  private async decrementInventory(productId: string, color: string, size: string, quantity: number, _updates: Record<string, any>) {
    const key = this.invKey(color, size);
    const qRef = rtdb.ref(`product_inventory/${productId}/${key}/quantity`);
    await qRef.transaction((q: number | null) => {
      const curr = Number(q) || 0;
      const next = curr - (Number(quantity) || 0);
      return next < 0 ? 0 : next;
    });
  }

  // ----------------------- Expenses -----------------------
  async getExpenses(): Promise<Expense[]> {
    const expensesSnapshot = await rtdb.ref("expenses").once("value");
    const expensesData = expensesSnapshot.val() || {};
    return Object.entries(expensesData).map(([id, expense]: [string, any]) => ({
      ...expense,
      id,
      date: new Date(expense.date),
    })) as Expense[];
  }

  async createExpense(insertExpense: InsertExpense): Promise<Expense> {
    const expenseRef = rtdb.ref("expenses").push();
    const expenseId = expenseRef.key!;

    const expense: Expense = {
      ...insertExpense,
      id: expenseId,
      date: insertExpense.date || new Date(Date.now()),
    };

    await expenseRef.set({
      ...expense,
      date: expense.date.getTime(), // store as timestamp
    });

    return expense;
  }

  async getExpensesByDateRange(startDate: Date, endDate: Date): Promise<Expense[]> {
    const expenses = await this.getExpenses();
    return expenses.filter(expense => {
      const d = new Date(expense.date);
      return d >= startDate && d <= endDate;
    });
  }

  // ----------------------- Purchases -----------------------
  async getPurchases(): Promise<Purchase[]> {
    const purchasesSnapshot = await rtdb.ref("purchases").once("value");
    const purchasesData = purchasesSnapshot.val() || {};
    return Object.entries(purchasesData).map(([id, purchase]: [string, any]) => ({
      ...purchase,
      id,
      date: new Date(purchase.date),
    })) as Purchase[];
  }

  async createPurchase(insertPurchase: InsertPurchase): Promise<Purchase> {
    const ref = rtdb.ref("purchases").push();
    const id = ref.key!;

    const purchase: Purchase = {
      ...insertPurchase,
      id,
      date: insertPurchase.date || new Date(Date.now()),
    };

    await ref.set({
      ...purchase,
      date: purchase.date.getTime(), // store as timestamp
    });

    return purchase;
  }

  async getPurchasesByDateRange(startDate: Date, endDate: Date): Promise<Purchase[]> {
    const purchases = await this.getPurchases();
    return purchases.filter(p => {
      const d = new Date(p.date);
      return d >= startDate && d <= endDate;
    });
  }

  // ----------------------- Dashboard -----------------------
  async getDashboardStats(): Promise<{
    totalProducts: number;
    todaySales: number;
    outOfStockCount: number;
    onlineOrdersCount: number;
  }> {
    const products = await this.getProducts();
    const totalProducts = products.length;
    const outOfStockCount = products.filter(p => p.status === "out-of-stock").length;

    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);

    const sales = await this.getSalesByDateRange(start, end);
    const todaySales = sales.reduce((sum, sale) => sum + (parseFloat((sale as any).total) || 0), 0);
    const onlineOrdersCount = sales.filter(sale => (sale as any).channel === "online").length;

    return { totalProducts, todaySales, outOfStockCount, onlineOrdersCount };
  }
}

export const storage = new RealtimeStorage();
