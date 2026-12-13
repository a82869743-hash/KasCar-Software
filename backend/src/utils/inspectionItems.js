// Pre-inspection (vehicle receiving) and post-inspection (before delivery) items.
// Each item is ticked OK / Issue / N/A and can have its own photos and videos.
// The lists are editable in Super Admin; these are the starting lists.
// Customer approval is not a list item: the customer approves the report on the WhatsApp
// link (or the counter marks it), see job_checklists.customer_approved_at.

const PRE = {
  'Vehicle details': ['Vehicle number, make & model', 'Odometer reading', 'Fuel level'],
  Photos: ['360° exterior photos'],
  'Body & paint': ['Existing scratches and dents', 'Existing paint damage / repaint', 'Bumper and body panel condition'],
  'Glass & lights': ['Windshield, windows and lights'],
  Wheels: ['Alloy wheels and tyres'],
  Interior: ['Interior condition (seats, dashboard, carpets)'],
  Electrical: ['Electrical functions (lights, horn, AC, windows)'],
  'Belongings & keys': ['Personal belongings check', 'Keys received'],
};

const POST = {
  Photos: ['360° after-service photos'],
  'Body & paint': [
    'All body panels checked', 'No new scratches or dents', 'Paint finish and colour match (if applicable)',
    'PPF edges and bubbles (if applicable)', 'Ceramic coating finish (if applicable)',
  ],
  Cleaning: ['Exterior cleanliness', 'Interior cleanliness', 'Tyres and alloys cleaned'],
  'Glass, lights & electrical': ['Glass, lights and mirrors checked', 'Electrical functions rechecked'],
  'Belongings & keys': ['Customer belongings returned', 'Keys returned'],
};

// The first arrival / handover list (before pre/post inspections). An install still on exactly
// this list is moved to the new lists; a list the garage changed is left alone.
const OLD_CONDITION = {
  Body: ['Front bumper', 'Rear bumper', 'Bonnet', 'Roof', 'Boot / tailgate', 'Left side doors', 'Right side doors', 'Left fender', 'Right fender'],
  'Glass & mirrors': ['Windscreen', 'Rear glass', 'Side mirrors', 'Window glasses'],
  Lights: ['Headlights', 'Tail lights', 'Indicators', 'Fog lamps'],
  Wheels: ['Tyres', 'Alloys / wheel caps', 'Spare wheel'],
  Interior: ['Seats', 'Dashboard', 'Floor mats', 'Roof lining'],
  Working: ['AC', 'Music system', 'Power windows', 'Horn', 'Warning lights on dashboard'],
};

const flat = (groups) => Object.entries(groups).flatMap(([g, labels]) => labels.map((l) => `${g}|${l}`));

module.exports = { PRE, POST, OLD_CONDITION, flat };
