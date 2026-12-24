using my from '../db/schema';

service my.Catalog @(path: '/catalog') {
  entity Orders as projection on my.Orders where stock > 0;
  type Channel : String enum { web; shop };
  action submit (order : Orders:ID, channel : Channel) returns { stock : Integer };
  event Submitted : { ID : UUID; channel : Channel };
}

annotate my.Catalog.Orders with @UI.LineItem: [
  { $Type: 'UI.DataField', Value: status },
  { $Type: 'UI.DataFieldForAction', Action: 'my.Catalog.cancel', Label: 'Cancel', ![@UI.Hidden]: (stock > 0) }
];
