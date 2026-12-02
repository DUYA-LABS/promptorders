// The fictional distributor "Harbor Lane Foodservice Supply" and its customers. All names are made up;
// every email uses the reserved .test domain.

export type SampleItem = { sku: string; name: string; description: string; unit: string; price: number };

const items: SampleItem[] = [];
let n = 1000;
const add = (name: string, description: string, unit: string, price: number) => {
  n += 1;
  items.push({ sku: `HLF-${n}`, name, description, unit, price });
};

for (const [size, label] of [['S', 'Small'], ['M', 'Medium'], ['L', 'Large'], ['XL', 'X-Large']] as const) {
  add(`Nitrile gloves ${label}`, `Powder-free, blue, 4 mil, size ${size}, 100/box`, 'bx', 8.99);
  add(`Vinyl gloves ${label}`, `Powder-free, clear, size ${size}, 100/box`, 'bx', 5.49);
}
add('Poly food-service gloves', 'Disposable, one size, 500/box', 'bx', 6.25);
for (const oz of [8, 10, 12, 16, 20]) add(`Hot paper cup ${oz} oz`, `White, single wall, ${oz} oz, 1000/case`, 'cs', 38 + oz * 1.5);
for (const oz of [12, 16, 20, 24, 32]) add(`Cold PET cup ${oz} oz`, `Clear plastic, ${oz} oz, 1000/case`, 'cs', 45 + oz * 1.2);
add('Hot cup lid 8 oz', 'White sip lid, fits 8 oz hot cup, 1000/case', 'cs', 24.5);
add('Hot cup lid 12-20 oz', 'White sip lid, fits 12-20 oz hot cups, 1000/case', 'cs', 27.75);
add('Cold cup flat lid 12-24 oz', 'Clear flat lid with straw slot, 1000/case', 'cs', 21.0);
add('Cold cup dome lid 12-24 oz', 'Clear dome lid with hole, 1000/case', 'cs', 29.5);
add('Paper straws wrapped', 'Wrapped, 7.75 in, 3000/case', 'cs', 52.0);
add('Plastic straws wrapped', 'Wrapped, 7.75 in, black, 2000/case', 'cs', 19.5);
for (const s of ['6x6', '8x8', '9x9']) add(`Foam hinged container ${s}`, `White foam clamshell, ${s} in, 200/case`, 'cs', 28 + Number(s[0]) * 2);
for (const [no, oz] of [[1, 30], [2, 49], [3, 75], [4, 110], [8, 46]] as const) add(`Kraft takeout box #${no}`, `Folding paper box, ${oz} oz, 200/case`, 'cs', 40 + no * 6);
for (const oz of [8, 12, 16, 32]) add(`Deli container ${oz} oz with lid`, `Clear PP round container and lid, ${oz} oz, 240/case`, 'cs', 34 + oz * 0.6);
for (const oz of [12, 16, 32]) add(`Paper soup cup ${oz} oz with lid`, `Double-poly paper food cup and vented lid, ${oz} oz, 250/case`, 'cs', 41 + oz * 0.7);
add('Aluminum steam pan half size', 'Half-size, deep, 100/case', 'cs', 56.0);
add('Aluminum steam pan full size', 'Full-size, deep, 50/case', 'cs', 61.0);
add('Aluminum pan lid half size', 'Board lid for half-size pan, 100/case', 'cs', 33.0);
for (const w of ['Medium weight', 'Heavy weight']) {
  for (const k of ['fork', 'knife', 'spoon']) add(`Plastic ${k} ${w.toLowerCase()}`, `${w} polystyrene ${k}, white, 1000/case`, 'cs', w === 'Heavy weight' ? 24 : 17);
}
add('Wrapped cutlery kit', 'Fork, knife, napkin, salt and pepper, 250/case', 'cs', 36.0);
add('Beverage napkin', '1-ply, white, 4000/case', 'cs', 23.0);
add('Dinner napkin', '2-ply, white, 1/8 fold, 3000/case', 'cs', 48.0);
add('Dispenser napkin', 'Interfold, kraft, 6000/case', 'cs', 39.0);
add('Paper towel roll', 'Hardwound roll, 8 in x 600 ft, 12 rolls/case', 'cs', 42.0);
add('Multifold paper towels', 'White, 250/pack, 16 packs/case', 'cs', 31.0);
add('C-fold paper towels', 'White, 200/pack, 12 packs/case', 'cs', 33.5);
add('Toilet tissue', '2-ply, 500 sheets, 96 rolls/case', 'cs', 54.0);
add('Jumbo toilet tissue roll', '2-ply, 9 in jumbo roll, 12 rolls/case', 'cs', 46.0);
for (const w of [12, 18]) {
  add(`Aluminum foil roll ${w} in`, `Standard foil, ${w} in x 500 ft`, 'rl', w === 12 ? 21 : 32);
  add(`Plastic food film ${w} in`, `PVC cling film with cutter box, ${w} in x 2000 ft`, 'rl', w === 12 ? 17 : 24);
}
add('Parchment sheets', 'Half-sheet pan liner, 1000/case', 'cs', 44.0);
add('Deli paper sheets', 'Dry wax, 12x12 in, 1000/box', 'bx', 9.75);
for (const [g, mil, price] of [[33, 1.2, 38], [45, 1.5, 46], [55, 1.7, 52]] as const) add(`Trash liner ${g} gal`, `Black, ${mil} mil, 100/case`, 'cs', price);
add('Can liner 16 gal clear', 'Clear, 0.5 mil, 500/case', 'cs', 29.0);
for (const no of [6, 8, 12, 20]) add(`Kraft bag #${no}`, `Brown paper grocery bag #${no}, 500/bundle`, 'pk', 18 + no);
add('T-shirt bag 1/6 size', 'White plastic, 1000/case', 'cs', 22.0);
add('Pot and pan detergent', 'Manual dish soap, 1 gallon', 'gal', 14.5);
add('Heavy-duty degreaser', 'Kitchen degreaser concentrate, 1 gallon', 'gal', 18.75);
add('Quat sanitizer', 'Food-contact sanitizer concentrate, 1 gallon', 'gal', 21.0);
add('Bleach', 'Germicidal bleach 8.25%, 1 gallon', 'gal', 6.5);
add('Glass cleaner', 'Ready to use, 1 quart spray, 12/case', 'cs', 34.0);
add('Floor cleaner neutral', 'Concentrate, 1 gallon', 'gal', 15.0);
add('Scrub sponges', 'Heavy-duty, green and yellow, 20/pack', 'pk', 12.5);
add('Scouring pads', 'Green, 6x9 in, 20/box', 'bx', 11.0);
add('Stainless steel scrubbers', '50 g, 12/pack', 'pk', 9.0);
add('Mop head cotton', 'Loop end, large, 12/case', 'cs', 48.0);
add('Bar towels', 'Ribbed cotton, white, dozen', 'dz', 13.5);
add('Fryer oil', 'Soybean frying oil, 35 lb jug', 'ea', 38.5);
add('Canola oil', 'Pure canola oil, 1 gallon', 'gal', 15.25);
add('Extra virgin olive oil', '1 gallon tin', 'gal', 42.0);
add('All-purpose flour', 'Unbleached, 50 lb bag', 'bg', 24.0);
add('Bread flour', 'High gluten, 50 lb bag', 'bg', 27.0);
add('Granulated sugar', 'Cane sugar, 50 lb bag', 'bg', 39.0);
add('Brown sugar', 'Light brown, 25 lb bag', 'bg', 28.0);
add('Long grain white rice', '25 lb bag', 'bg', 19.5);
add('Jasmine rice', '25 lb bag', 'bg', 31.0);
add('Kosher salt', 'Coarse, 3 lb box, 12/case', 'cs', 36.0);
add('Iodized salt', '26 oz canister, 24/case', 'cs', 22.0);
add('Black pepper ground', 'Restaurant grind, 5 lb', 'ea', 34.0);
add('Garlic powder', '6 lb', 'ea', 29.0);
add('Paprika', '5 lb', 'ea', 27.5);
add('Crushed red pepper', '4 lb', 'ea', 18.0);
add('Whole peeled tomatoes', '#10 can, 6/case', 'cs', 33.0);
add('Crushed tomatoes', '#10 can, 6/case', 'cs', 31.5);
add('Tomato paste', '#10 can, 6/case', 'cs', 37.0);
add('Black beans', '#10 can, 6/case', 'cs', 29.0);
add('Chickpeas', '#10 can, 6/case', 'cs', 30.0);
add('Ketchup packets', '9 g packets, 1000/case', 'cs', 24.0);
add('Mustard packets', '5.5 g packets, 500/case', 'cs', 15.0);
add('Mayonnaise packets', '12 g packets, 500/case', 'cs', 27.0);
add('Mayonnaise', 'Heavy duty, 1 gallon jar, 4/case', 'cs', 52.0);
add('Ketchup bulk', '#10 can, 6/case', 'cs', 34.0);
add('Hot sauce', '1 gallon', 'gal', 21.0);
add('Soy sauce', '1 gallon', 'gal', 16.5);
add('Coffee whole bean house blend', 'Medium roast, 5 lb bag', 'bg', 47.0);
add('Coffee ground decaf', '5 lb bag', 'bg', 49.0);
add('Black tea bags', 'Individually wrapped, 100/box', 'bx', 8.5);
add('Green tea bags', 'Individually wrapped, 100/box', 'bx', 9.5);
add('Creamer cups', 'Half and half, 3/8 oz, 400/case', 'cs', 21.5);
add('Sugar packets', '2.8 g, 2000/case', 'cs', 19.0);
add('Sweetener packets pink', '1000/case', 'cs', 16.0);
add('Honey', '5 lb jug', 'ea', 23.0);
add('Maple-flavored syrup', '1 gallon', 'gal', 17.0);
add('Butter solid salted', '36 x 1 lb', 'cs', 148.0);
add('Butter cups', 'Whipped, 5 g cups, 600/case', 'cs', 41.0);
add('Large eggs', 'Grade A, 15 dozen/case', 'cs', 49.0);
add('Liquid whole eggs', '2 lb carton, 6/case', 'cs', 38.0);
add('Whole milk', '1 gallon, 4/case', 'cs', 21.5);
add('Heavy cream', '1/2 gallon, 6/case', 'cs', 47.0);
add('Cheddar cheese shredded', 'Mild, 5 lb bag, 4/case', 'cs', 79.0);
add('Mozzarella shredded', 'Low moisture, 5 lb bag, 4/case', 'cs', 74.0);
add('American cheese sliced', '160 slices, 5 lb, 4/case', 'cs', 68.0);
add('Parmesan grated', '5 lb bag', 'ea', 39.0);
add('Penne pasta', '20 lb case', 'cs', 24.0);
add('Spaghetti', '20 lb case', 'cs', 23.0);
add('Elbow macaroni', '20 lb case', 'cs', 22.0);
add('Hamburger buns', '4 in, 8 dozen/case', 'cs', 29.0);
add('Hot dog buns', '6 in, 8 dozen/case', 'cs', 27.0);
add('Flour tortillas 10 in', '12 dozen/case', 'cs', 26.0);
add('Corn tortillas 6 in', '30 dozen/case', 'cs', 21.0);
add('French fries straight cut', '3/8 in, 6 x 5 lb/case', 'cs', 41.0);
add('Sweet potato fries', '6 x 2.5 lb/case', 'cs', 52.0);
add('Chicken breast boneless', 'Individually frozen, 4 x 10 lb/case', 'cs', 118.0);
add('Chicken wings', 'Jumbo, frozen, 4 x 10 lb/case', 'cs', 132.0);
add('Ground beef 80/20', '10 lb chub, 4/case', 'cs', 162.0);
add('Bacon sliced', '14-18 count, 15 lb case', 'cs', 89.0);
add('Romaine hearts', '48 count case', 'cs', 44.0);
add('Iceberg lettuce', '24 count case', 'cs', 36.0);
add('Yellow onions', 'Jumbo, 50 lb bag', 'bg', 29.0);
add('Russet potatoes', '70 count, 50 lb case', 'cs', 34.0);
add('Roma tomatoes', '25 lb case', 'cs', 31.0);
add('Lemons', '115 count case', 'cs', 46.0);
add('Limes', '175 count case', 'cs', 39.0);
add('Avocados', 'Hass, 48 count case', 'cs', 62.0);
add('Bottled water', '16.9 oz, 24/case', 'cs', 6.5);
add('Cola cans', '12 oz, 24/case', 'cs', 14.0);
add('Orange juice', '1/2 gallon, 6/case', 'cs', 28.0);

export const CATALOGUE = items;

export const CUSTOMERS = [
  { name: 'Bistro 21', email: 'dana@bistro21.test', ship_to: '21 Harbor St, Portland, ME 04101' },
  { name: 'Harbor Grill', email: 'orders@harborgrill.test', ship_to: '9 Wharf Rd, Portland, ME 04101' },
  { name: 'Maple Street Diner', email: 'maria@maplestreetdiner.test', ship_to: '140 Maple St, Westbrook, ME 04092' },
  { name: 'Golden Wok', email: 'kitchen@goldenwok.test', ship_to: '33 Forest Ave, Portland, ME 04101' },
  { name: 'Sunrise Bakery', email: 'buying@sunrisebakery.test', ship_to: '7 Elm St, South Portland, ME 04106' },
  { name: 'Riverside Cafe', email: 'tom@riversidecafe.test', ship_to: '2 River Rd, Westbrook, ME 04092' },
  { name: 'Taqueria El Sol', email: 'pedidos@taqueriaelsol.test', ship_to: '88 Congress St, Portland, ME 04101' },
  { name: 'Pine Ridge School Cafeteria', email: 'foodservice@pineridgeschools.test', ship_to: '500 School Ln, Gorham, ME 04038' },
  { name: 'Northside Pizza Co', email: 'manager@northsidepizza.test', ship_to: '61 North St, Portland, ME 04101' },
  { name: 'Blue Fin Sushi', email: 'chef@bluefinsushi.test', ship_to: '15 Exchange St, Portland, ME 04101' },
  { name: 'The Daily Grind Coffee', email: 'supplies@dailygrind.test', ship_to: '4 Free St, Portland, ME 04101' },
  { name: "Mama Rosa's Trattoria", email: 'rosa@mamarosas.test', ship_to: '210 Fore St, Portland, ME 04101' },
  { name: 'Lakeside Country Club', email: 'purchasing@lakesidecc.test', ship_to: '1 Club Dr, Windham, ME 04062' },
  { name: 'Smokehouse 54', email: 'bbq@smokehouse54.test', ship_to: '54 Route 1, Scarborough, ME 04074' },
  { name: 'Green Bowl Salads', email: 'ops@greenbowl.test', ship_to: '12 Middle St, Portland, ME 04101' },
  { name: 'Corner Deli & Market', email: 'sam@cornerdeli.test', ship_to: '300 Brighton Ave, Portland, ME 04102' },
  { name: 'Hilltop Senior Living', email: 'dietary@hilltopliving.test', ship_to: '75 Hill Rd, Falmouth, ME 04105' },
  { name: 'Bayview Hotel Kitchen', email: 'fnb@bayviewhotel.test', ship_to: '100 Commercial St, Portland, ME 04101' },
  { name: 'Campus Eats', email: 'orders@campuseats.test', ship_to: '96 Falmouth St, Portland, ME 04103' },
  { name: 'Fresh Press Juice Bar', email: 'hello@freshpress.test', ship_to: '18 Pine St, Portland, ME 04102' },
];

export const sku = (name: string): SampleItem => {
  const it = items.find((i) => i.name === name);
  if (!it) throw new Error(`sample catalogue has no item named "${name}"`);
  return it;
};
