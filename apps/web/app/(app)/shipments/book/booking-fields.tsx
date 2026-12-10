import { TRAX_PRODUCT_TYPES, TRAX_SHIPPING_MODES, type TraxPickupAddress } from "@delta/integrations";
import { Field, Input, Select } from "@/components/ui";

/** Defaults come from how this business ships: Regular, under 1 kg, shawls / customized jewellery. */
export function ProductSelect({ id = "productTypeId", label = "Product type" }: { id?: string; label?: string }) {
  return (
    <Field label={label} htmlFor={id}>
      <Select id={id} name="productTypeId" defaultValue="1">
        {Object.entries(TRAX_PRODUCT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Select>
    </Field>
  );
}
export function ModeSelect({ id = "shippingModeId" }: { id?: string }) {
  return (
    <Field label="Shipping mode" htmlFor={id}>
      <Select id={id} name="shippingModeId" defaultValue="1">
        {Object.entries(TRAX_SHIPPING_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Select>
    </Field>
  );
}
export function PickupSelect({ pickups, id = "pickupAddressId" }: { pickups: TraxPickupAddress[]; id?: string }) {
  return (
    <Field label="Pickup address" htmlFor={id}>
      <Select id={id} name="pickupAddressId" defaultValue={pickups[0]?.id}>
        {pickups.map((p) => <option key={p.id} value={p.id}>{p.city} — {p.address}</option>)}
      </Select>
    </Field>
  );
}
export function WeightInput({ id = "weight" }: { id?: string }) {
  return (
    <Field label="Weight (kg)" htmlFor={id}>
      <Input id={id} name="weight" type="number" step="0.05" min="0.05" max="50" defaultValue="0.5" required />
    </Field>
  );
}
