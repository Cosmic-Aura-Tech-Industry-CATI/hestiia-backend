import mongoose from 'mongoose';
import { MenuItem, slugify, type IFoodItemDocument } from './menu.model.js';
import { db } from '../../shared/config/store.js';
import { AppError } from '../../shared/utils/appError.js';
import { Order } from '../orders/order.model.js';
import { escapeRegex } from '../../shared/utils/index.js';

export const menuService = {
  /**
   * Helper to format a Mongoose dish document or lean object
   */
  formatDish(doc: any) {
    const id = doc?._id ? doc._id.toString() : (doc?.id || '');
    return {
      id,
      _id: doc?._id || id,
      name: doc?.name || '',
      slug: doc?.slug || '',
      category: doc?.category || '',
      description: doc?.description || '',
      fullDescription: doc?.fullDescription || '',
      price: doc?.price ?? 0,
      fullPrice: doc?.fullPrice ?? doc?.price ?? 0,
      halfPrice: doc?.halfPrice,
      compareAtPrice: doc?.compareAtPrice,
      image: doc?.image || '/uploads/menu/default-dish.webp',
      isVeg: doc?.isVeg ?? true,
      isSignature: doc?.isSignature ?? false,
      spiceLevel: doc?.spiceLevel ?? 2,
      preparationTime: doc?.preparationTime || '20 mins',
      ingredients: doc?.ingredients || [],
      chefNote: doc?.chefNote || '',
      available: doc?.available ?? true,
      displayOrder: doc?.displayOrder ?? 0,
      createdAt: doc?.createdAt || new Date(),
      updatedAt: doc?.updatedAt || new Date(),
    };
  },

  /**
   * Fast lookup helper for dish by ObjectId, slug, or exact name
   */
  async findDishDoc(idOrSlug: string) {
    if (mongoose.Types.ObjectId.isValid(idOrSlug)) {
      const byId = await MenuItem.findById(idOrSlug);
      if (byId) return byId;
    }
    return MenuItem.findOne({
      $or: [
        { slug: idOrSlug },
        { name: { $regex: new RegExp(`^${escapeRegex(idOrSlug)}$`, 'i') } },
      ],
    });
  },

  /**
   * 1. Public Menu (Optimized lean query with index coverage)
   */
  async getPublicMenu(query: { category?: string; isVeg?: string; search?: string; availableOnly?: string }) {
    const { category, isVeg, search, availableOnly } = query;

    const filter: any = {};
    const andConditions: any[] = [];

    // Available only by default, and exclude soft-archived dishes from public storefront
    if (availableOnly !== 'false') {
      filter.available = true;
    }
    andConditions.push({ name: { $not: /^\[Archived\]/ } });

    // Category filtering
    if (category && category !== 'All' && category !== 'all') {
      const cleanCat = category.trim();
      const capitalized = cleanCat.charAt(0).toUpperCase() + cleanCat.slice(1).toLowerCase();
      andConditions.push({
        $or: [{ category: cleanCat }, { category: capitalized }],
      });
    }

    // Vegetarian filtering
    if (isVeg !== undefined) {
      filter.isVeg = isVeg === 'true';
    }

    // Keyword search (combined with category via $and so neither overwrites the other)
    if (search && search.trim()) {
      const term = escapeRegex(search.trim());
      andConditions.push({
        $or: [
          { name: { $regex: term, $options: 'i' } },
          { description: { $regex: term, $options: 'i' } },
          { ingredients: { $regex: term, $options: 'i' } },
        ],
      });
    }

    if (andConditions.length > 0) {
      filter.$and = andConditions;
    }

    let dishes: any[] = [];
    if (mongoose.connection.readyState === 1) {
      try {
        dishes = await MenuItem.find(filter)
          .select('name slug category description price fullPrice halfPrice compareAtPrice image isVeg isSignature spiceLevel preparationTime ingredients available displayOrder createdAt')
          .sort({ displayOrder: 1, createdAt: 1 })
          .lean();
      } catch {
        dishes = [];
      }
    }

    // High availability fallback to in-memory store if DB is offline or empty during startup
    if (dishes.length === 0 && mongoose.connection.readyState !== 1) {
      let local = (db.getState().dishes || []).filter((d) => !/^\[Archived\]/.test(d.name || ''));
      if (availableOnly !== 'false') {
        local = local.filter((d) => d.available !== false);
      }
      if (category && category !== 'All' && category !== 'all') {
        local = local.filter((d) => d.category.toLowerCase() === category.toLowerCase());
      }
      if (isVeg !== undefined) {
        local = local.filter((d) => d.isVeg === (isVeg === 'true'));
      }
      if (search && search.trim()) {
        const term = search.trim().toLowerCase();
        local = local.filter((d) => d.name.toLowerCase().includes(term) || d.description?.toLowerCase().includes(term));
      }
      return {
        total: local.length,
        dishes: local.map((d) => this.formatDish(d)),
      };
    }

    return {
      total: dishes.length,
      dishes: dishes.map((d) => this.formatDish(d)),
    };
  },

  /**
   * 2. Single Dish Lookup (Detail view with fullDescription and chefNote)
   */
  async getDishById(id: string) {
    let dish: any = null;

    if (mongoose.connection.readyState === 1) {
      try {
        if (mongoose.Types.ObjectId.isValid(id)) {
          dish = await MenuItem.findById(id).lean();
        }

        if (!dish) {
          dish = await MenuItem.findOne({ slug: id.trim().toLowerCase() }).lean();
        }
        if (!dish) {
          dish = await MenuItem.findOne({
            name: { $regex: new RegExp(`^${escapeRegex(id)}$`, 'i') },
          }).lean();
        }
      } catch { }
    }

    if (!dish && mongoose.connection.readyState !== 1) {
      const local = (db.getState().dishes || []).find(
        (d) => d.id === id || (d as any)._id === id || d.slug === id || d.name.toLowerCase() === id.toLowerCase()
      );
      if (local) dish = local;
    }

    if (!dish) {
      throw new AppError('Food item not found.', 404);
    }

    return this.formatDish(dish);
  },

  /**
   * 3. Admin Dishes (Optimized pagination and filtering)
   */
  async getAdminDishes(query: { category?: string; search?: string; available?: string; page?: string; limit?: string }) {
    const { category, search, available, page = '1', limit = '50' } = query;

    const filter: any = {};

    if (category && category !== 'All' && category !== 'all') {
      filter.category = { $regex: new RegExp(`^${escapeRegex(category.trim())}$`, 'i') };
    }

    if (available !== undefined && available !== 'all') {
      filter.available = available === 'true';
    }

    if (search && search.trim()) {
      const term = escapeRegex(search.trim());
      filter.$or = [
        { name: { $regex: term, $options: 'i' } },
        { category: { $regex: term, $options: 'i' } },
        { description: { $regex: term, $options: 'i' } },
      ];
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 50));
    const skip = (pageNum - 1) * limitNum;

    const [total, dishes] = await Promise.all([
      Object.keys(filter).length === 0
        ? MenuItem.estimatedDocumentCount()
        : MenuItem.countDocuments(filter),
      MenuItem.find(filter)
        .select('-__v')
        .sort({ displayOrder: 1, createdAt: 1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    return {
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      dishes: dishes.map((d) => this.formatDish(d)),
    };
  },

  /**
   * 4. Create Dish (Direct MongoDB Atlas insertion with unique slug and order calculation)
   */
  async createDish(data: any, username = 'admin') {
    const {
      name,
      category,
      description,
      fullDescription,
      price,
      fullPrice,
      halfPrice,
      compareAtPrice,
      image,
      isVeg,
      isSignature,
      spiceLevel,
      preparationTime,
      ingredients,
      chefNote,
      available = true,
      displayOrder,
    } = data;

    if (!name || !name.trim()) {
      throw new AppError('Dish name is required.', 400);
    }
    if (!category || !category.trim()) {
      throw new AppError('Dish category is required.', 400);
    }
    const hasFull = fullPrice !== undefined && fullPrice !== null && fullPrice !== '';
    const hasHalf = halfPrice !== undefined && halfPrice !== null && halfPrice !== '';
    const hasBase = price !== undefined && price !== null && price !== '';

    const numericFull = hasFull ? Number(fullPrice) : undefined;
    const numericHalf = hasHalf ? Number(halfPrice) : undefined;
    const numericBase = hasBase ? Number(price) : undefined;

    if (
      (numericFull !== undefined && (isNaN(numericFull) || numericFull < 0)) ||
      (numericHalf !== undefined && (isNaN(numericHalf) || numericHalf < 0)) ||
      (numericBase !== undefined && (isNaN(numericBase) || numericBase < 0))
    ) {
      throw new AppError('Prices must be non-negative numbers.', 400);
    }

    const numericPrice = numericBase ?? numericFull ?? numericHalf ?? 0;

    const cleanName = name.trim();

    // Auto-generate unique slug
    let baseSlug = slugify(cleanName);
    let targetSlug = baseSlug;
    let counter = 1;
    while (await MenuItem.findOne({ slug: targetSlug }).select('_id').lean()) {
      targetSlug = `${baseSlug}-${counter}`;
      counter++;
    }

    // Auto-calculate next displayOrder if not provided
    let order = displayOrder;
    if (order === undefined || order === null) {
      const highest = await MenuItem.findOne().sort({ displayOrder: -1 }).select('displayOrder').lean();
      order = highest ? (highest.displayOrder ?? 0) + 1 : 1;
    }

    // Parse ingredients array
    let parsedIngredients: string[] = [];
    if (Array.isArray(ingredients)) {
      parsedIngredients = ingredients.map((i) => String(i).trim()).filter(Boolean);
    } else if (typeof ingredients === 'string') {
      parsedIngredients = ingredients.split(',').map((s) => s.trim()).filter(Boolean);
    }

    try {
      const created = await MenuItem.create({
        name: cleanName,
        slug: targetSlug,
        category: category.trim(),
        description: (description || '').trim(),
        fullDescription: (fullDescription || description || '').trim(),
        price: numericPrice,
        fullPrice: numericFull,
        halfPrice: numericHalf,
        compareAtPrice: compareAtPrice ? Number(compareAtPrice) : undefined,
        image: image || '/uploads/menu/default-dish.webp',
        isVeg: Boolean(isVeg),
        isSignature: Boolean(isSignature),
        spiceLevel: [1, 2, 3].includes(Number(spiceLevel)) ? (Number(spiceLevel) as 1 | 2 | 3) : 2,
        preparationTime: preparationTime ? String(preparationTime).trim() : '20 mins',
        ingredients: parsedIngredients,
        chefNote: chefNote ? String(chefNote).trim() : '',
        available: Boolean(available),
        displayOrder: Number(order),
      });

      db.logAudit('CREATE_FOOD_ITEM', username, `Created food item in database: ${created.name} (₹${created.price})`);
      return this.formatDish(created.toJSON());
    } catch (err: any) {
      if (err.code === 11000) {
        throw new AppError('A dish with this name or slug already exists.', 409);
      }
      throw err;
    }
  },

  /**
   * 5. Update Dish (Optimized findByIdAndUpdate in MongoDB Atlas)
   */
  async updateDish(dishId: string, data: any, username = 'admin') {
    const dish = await this.findDishDoc(dishId);
    if (!dish) {
      throw new AppError('Food item not found.', 404);
    }

    const {
      name,
      category,
      description,
      fullDescription,
      price,
      fullPrice,
      halfPrice,
      compareAtPrice,
      image,
      isVeg,
      isSignature,
      spiceLevel,
      preparationTime,
      ingredients,
      chefNote,
      available,
      displayOrder,
    } = data;

    const updateFields: any = {};
    const unsetFields: Record<string, 1> = {};

    if (name !== undefined) {
      const cleanName = name.trim();
      if (!cleanName) {
        throw new AppError('Dish name cannot be empty.', 400);
      }
      updateFields.name = cleanName;
      const baseSlug = slugify(cleanName);
      const slugCollision = await MenuItem.exists({ slug: baseSlug, _id: { $ne: dish._id } });
      updateFields.slug = slugCollision ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;
    }

    if (category !== undefined) {
      updateFields.category = category.trim();
    }

    if (description !== undefined) {
      updateFields.description = description.trim();
    }

    if (fullDescription !== undefined) {
      updateFields.fullDescription = fullDescription.trim();
    }

    if (fullPrice !== undefined) {
      if (fullPrice === null || fullPrice === '') {
        unsetFields.fullPrice = 1;
      } else {
        const numFull = Number(fullPrice);
        if (isNaN(numFull) || numFull < 0) {
          throw new AppError('Full plate price must be a non-negative number.', 400);
        }
        updateFields.fullPrice = numFull;
      }
    }

    if (halfPrice !== undefined) {
      if (halfPrice === null || halfPrice === '') {
        unsetFields.halfPrice = 1;
      } else {
        const numHalf = Number(halfPrice);
        if (isNaN(numHalf) || numHalf < 0) {
          throw new AppError('Half plate price must be a non-negative number.', 400);
        }
        updateFields.halfPrice = numHalf;
      }
    }

    if (price !== undefined) {
      if (price === null || price === '') {
        updateFields.price = updateFields.fullPrice ?? updateFields.halfPrice ?? 0;
      } else {
        const numPrice = Number(price);
        if (isNaN(numPrice) || numPrice < 0) {
          throw new AppError('Selling price must be a non-negative number.', 400);
        }
        updateFields.price = numPrice;
      }
    } else if (updateFields.fullPrice !== undefined || updateFields.halfPrice !== undefined) {
      updateFields.price = updateFields.fullPrice ?? updateFields.halfPrice ?? dish.price;
    }

    if (compareAtPrice !== undefined) {
      updateFields.compareAtPrice = compareAtPrice ? Number(compareAtPrice) : null;
    }

    if (image !== undefined) {
      updateFields.image = image;
    }

    if (isVeg !== undefined) {
      updateFields.isVeg = Boolean(isVeg);
    }

    if (isSignature !== undefined) {
      updateFields.isSignature = Boolean(isSignature);
    }

    if (spiceLevel !== undefined) {
      updateFields.spiceLevel = [1, 2, 3].includes(Number(spiceLevel)) ? Number(spiceLevel) : 2;
    }

    if (preparationTime !== undefined) {
      updateFields.preparationTime = String(preparationTime).trim();
    }

    if (ingredients !== undefined) {
      updateFields.ingredients = Array.isArray(ingredients)
        ? ingredients.map((i) => String(i).trim()).filter(Boolean)
        : String(ingredients).split(',').map((s) => s.trim()).filter(Boolean);
    }

    if (chefNote !== undefined) {
      updateFields.chefNote = String(chefNote).trim();
    }

    if (available !== undefined) {
      updateFields.available = Boolean(available);
    }

    if (displayOrder !== undefined) {
      const numOrder = Number(displayOrder);
      if (isNaN(numOrder) || numOrder < 0) {
        throw new AppError('Display order must be a non-negative number.', 400);
      }
      updateFields.displayOrder = numOrder;
    }

    try {
      const updateOp: any = { $set: updateFields };
      if (Object.keys(unsetFields).length > 0) {
        updateOp.$unset = unsetFields;
      }
      const updated = await MenuItem.findByIdAndUpdate(
        dish._id,
        updateOp,
        { returnDocument: 'after', runValidators: true }
      ).lean();

      if (!updated) {
        throw new AppError('Food item not found or update failed.', 404);
      }

      db.logAudit('UPDATE_FOOD_ITEM', username, `Updated dish in database: ${updated.name}`);
      return this.formatDish(updated);
    } catch (err: any) {
      if (err.code === 11000) {
        throw new AppError('A dish with this name or slug already exists.', 409);
      }
      throw err;
    }
  },

  /**
   * 6. Toggle Stock Availability (Quick stock/86'd status toggle)
   */
  async toggleAvailability(dishId: string, available?: boolean, username = 'admin') {
    const dish = await this.findDishDoc(dishId);
    if (!dish) {
      throw new AppError('Food item not found.', 404);
    }

    const newStatus = available !== undefined ? Boolean(available) : !dish.available;

    const updated = await MenuItem.findByIdAndUpdate(
      dish._id,
      { $set: { available: newStatus } },
      { returnDocument: 'after' }
    ).lean();

    const statusText = newStatus ? 'Available' : 'Unavailable (86’d)';
    db.logAudit('TOGGLE_DISH_AVAILABILITY', username, `${dish.name} set to ${statusText}`);

    return { dish: this.formatDish(updated), statusText };
  },

  /**
   * 7. Delete / Safe Archive Dish
   */
  async deleteDish(dishId: string, username = 'admin', force = false) {
    const dish = await this.findDishDoc(dishId);
    if (!dish) {
      throw new AppError('Food item not found.', 404);
    }

    // Check if historical orders reference this dish (query MongoDB Atlas directly)
    let hasOrders = false;
    if (!force) {
      if (mongoose.connection.readyState === 1) {
        hasOrders = Boolean(
          await Order.exists({
            $or: [
              { 'items.dishId': dish._id.toString() },
              ...(dish.slug ? [{ 'items.dishId': dish.slug }] : []),
            ],
          })
        );
      } else {
        const orders = db.getState().orders || [];
        hasOrders = orders.some((o) =>
          o.items.some((item) => item.dishId === dish._id.toString() || item.dishId === dish.slug)
        );
      }
    }

    if (hasOrders && !force) {
      const archivedName = /^\[Archived\]/i.test(dish.name) ? dish.name : `[Archived] ${dish.name}`;
      await MenuItem.findByIdAndUpdate(dish._id, {
        $set: { available: false, name: archivedName },
      });

      db.logAudit('ARCHIVE_FOOD_ITEM', username, `Archived dish with historical orders: ${dish.name}`);
      return {
        archived: true,
        message: `${dish.name} has historical order records and has been safely archived and marked unavailable.`,
      };
    }

    await MenuItem.findByIdAndDelete(dish._id).lean();

    db.logAudit('DELETE_FOOD_ITEM', username, `Permanently deleted unused dish from database: ${dish.name}`);
    return {
      archived: false,
      message: `${dish.name} was permanently removed from the menu.`,
    };
  },
};
