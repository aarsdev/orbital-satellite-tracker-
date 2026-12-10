# ORBITAL — Global Space Intelligence

Interactive 3D Earth and real-time satellite tracking website

An independent, real-time space and Earth intelligence dashboard featuring live satellite propagation, interactive 3D/2D orbital mapping, space weather monitoring, and global environmental telemetry.
Live Demo: https://aarsdev.github.io/orbital-satellite-tracker-/

Features

• Real-Time Satellite Tracking: Propagates satellite trajectories using the SGP4 orbital model with live orbital data sourced from CelesTrak.
• Interactive Earth & Orbital View:
	• Multiple base layers (Blue Marble, Night Lights, and Topography) with toggleable city markers and orbit trails.
	• Filterable object catalog across Space Stations, Starlink, GPS / GNSS, Weather, GEO, and Other satellites.
	• Support for custom TLE imports, object inspection, ISS Mission Panel, Ground-Track Map, and browser-saved Favorites.
	• Camera controls including Follow Selected, Auto Rotate, Reset View, and Cinema Mode.
• Space Weather: Live snapshots and telemetry from NOAA Space Weather Prediction Center (SWPC).
• Earth & Ocean Telemetry:
	• Earth Weather: Location-based weather conditions powered by Open-Meteo.
	• Air Quality: Gridded atmospheric model estimates via CAMS.
	• Ocean Observatory: Marine conditions across the North Atlantic, Central Pacific, Indian Ocean, and Southern Ocean.
• Natural Events & Seismic Activity: Tracks active environmental events via NASA EONET alongside 24-hour earthquake counts and magnitudes from the USGS.
• World Clocks: Multi-timezone reference clocks for mission and global tracking.

Data Sources & Models


Category	Source / Model
Orbital Data & Propagation	CelesTrak · SGP4
Space Weather	NOAA SWPC
Earth Weather & Air Quality	Open-Meteo · CAMS
Natural Events & Earthquakes	NASA EONET · USGS


Disclaimer

Satellite positions are propagated estimates intended for educational and visualization purposes only. Not for navigation or collision avoidance. This project is independent and is not affiliated with NASA, NOAA, or CelesTrak.

Author

Created by Aarush Balamurugan
Would you like me to expand this README.md with installation and local setup instructions, tech stack badges, or a project folder structure section if you tell me what frameworks or libraries you built it with?
