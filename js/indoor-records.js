// Manual exceptions and historical observations. See docs/indoor-coverage.md.
export const blocked = [
  ['GRR PVD', 'No usable OSM floor data. Apple lists indoor coverage.'],
  ['OAK', 'Existing CDN record. Floor repair needs usable licensed data or better OSM levels.'],
  ['ORF MEM SAV TYS MYR PNS VPS PGD AVL ILM HSV STT EYW CHA', 'Insufficient OSM indoor detail for publication.'],
];

export const apple = [
  ['ATL AUS BNA BOS BWI CLT CMH CVG DAL DEN DFW DTW EWR FLL HOU IAH IND JAN JAX JFK LAS LAX LGA MCI MCO MDW MIA MKE MSP OAK ORD PDX PHL PHX PIT RDU SAN SDF SEA SJC SNA STL', 'Both listed'],
  ['GRR PVD', 'Apple only'],
  ['ABQ ANC BDL BHM BOI CAE CHS CLE DAB DCA ECP GSO GSP HNL IAD LEX MHT MSY OMA ONT PBI PIE RIC RNO RSW SAT SFB SFO SJU SLC SMF SRQ TPA TUL TUS', 'Kova only on this list'],
];

export const publishes = [
  ['9e15639c5b6d4fc38af74e339a3a9365', '2,862 cells · Batch 12, three malls and restored outlines at four more'],
  ['4539a4ab137a476b86f73310de9815b6', '2,854 cells · Batch 11, twelve shopping centers and LAN'],
  ['a09c697225414e818b7c84620a0be7ec', '2,818 cells · Batch 10, ten malls and MLI'],
  ['4d64948de5024576a1abc34d4b147165', '2,795 cells · Batch 9, three malls and restored Lenox and Woodfield outlines'],
  ['f38756e6d78f4021a67b78c7a681826f', '2,783 cells · Batch 8, Freehold, Dulles and Park Meadows'],
  ['448d51c861734530a30869e80828f128', '2,777 cells · Batch 6, three malls, MOB and Portland Union Station'],
  ['e862cc27a393431d979e88e562291203', '2,765 cells · Batch 5, two malls and seven airports'],
  ['027f59fb776e4732b4711a1d3ff2d51e', '2,747 cells · Four malls and seven regional airports'],
  ['a06c7163a6cd4706a638bc805757f1da', '2,724 cells · BUF and five malls with partial directories'],
  ['f3bfbd6cdddf4ac295cb8ca3972fcc3a', '2,698 cells · CVG gate floors refreshed'],
  ['0b3856c1b96b4c8094154fc945cb954a', 'Southeast airports · CHS, RIC, GSP, GSO, ECP, LEX, CAE, JAN'],
  ['5cefc7b646a4414e995ace59bb4d8ff6', 'Baseline · 187 US venues including Puerto Rico'],
];
