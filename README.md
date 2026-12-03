# Bordeaux Live

Carte en direct du réseau TBM (Bordeaux Métropole) : trams A–F, bus, BAT³, prochains passages, info trafic, stations V³.

Bouton **3D** : carte inclinée, bâtiments en relief, véhicules en volume. Double-clic sur un véhicule (ou bouton « Vue embarquée ») pour le suivre caméra dans son sens de marche ; glisser la carte pour quitter.

Site 100 % statique : le navigateur interroge directement les flux open data de Bordeaux Métropole (CORS ouvert, clé publique open data).

| Donnée | Source |
|---|---|
| Positions des véhicules | GTFS-RT `vehicles` (rafraîchi toutes les 10 s) |
| Prochains passages | GTFS-RT `realtime` (trip updates, à l'ouverture d'une station) |
| Info trafic | GTFS-RT `alerts` |
| Vélos V³ | GBFS v3 `station_information` / `station_status` |
| Lignes, tracés, arrêts | GTFS statique → `data/network.json` |
| Fond de carte | CARTO Dark Matter / Positron (OpenStreetMap) |
| Bâtiments 3D | OpenFreeMap (tuiles OpenMapTiles, hauteurs OSM) |

## Lancer en local

```bash
python3 -m http.server 8765
```

Puis ouvrir http://localhost:8765.

## Mettre à jour le réseau (lignes, tracés, arrêts)

À relancer quand TBM change ses lignes (nouvelle saison, nouvelle ligne…) :

```bash
python3 tools/build_network.py
```

## Déployer

Copier le dossier tel quel sur n'importe quel hébergeur statique (Netlify, Vercel, GitHub Pages, Cloudflare Pages).

Projet non officiel, sans lien avec TBM ou Keolis.
