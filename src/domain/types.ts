export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export interface Profile {
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number; // rupees
}

export interface Dish {
  id: string;
  restaurantId: string;
  name: string;
  price: number;
  food: 'veg' | 'egg' | 'nonveg';
  jainFriendly: boolean;
  /** null means the data does not say. That is not the same as "none". */
  allergens: string[] | null;
  prepMinutes: number;
  spice: number;
  rating: number;
}

/** A guest in a group order, with their own food rules. */
export interface Eater {
  id: string;
  name: string;
  diet: Diet;
  allergens: string[];
}

export interface CartLine {
  dish: Dish;
  quantity: number;
  /** Absent when the account owner is eating. */
  eater?: Eater;
}
