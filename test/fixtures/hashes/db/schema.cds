namespace my;

type Status : String enum { open = 'O'; closed = 'C' };
type City : String(40);
type Address { street : String; city : City }

aspect Item { key pos : Integer; quantity : Integer }

context ref {
  type Reason : String;
  entity Reasons { key code : Reason }
}

/** An order. */
entity Orders {
  key ID      : UUID;
      status  : Status @title: 'Status';
      address : Address;
      doc     : String(10);
      ![$tag] : String;
      stock   : Integer @UI.Hidden: (stock > 0) @UI.Note: 'Pieces';
      price   : Decimal(9, 2) default 0;
      total   : Decimal(9, 2) = price * stock;
      copy    : type of status;
      items   : Composition of many Item;
} actions {
  action cancel (reason : ref.Reason @title: 'Reason') returns Address;
};
