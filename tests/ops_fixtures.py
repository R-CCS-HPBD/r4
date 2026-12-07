"""Locations of small synthetic operations inputs used by deployment tests.

Nothing here is loaded from the checkout's real inventories, rosters or site
profiles. Tests exercise generic deployment behavior against these files;
production-value checks belong in the operations repository.
"""

from pathlib import Path

FIXTURES = Path(__file__).resolve().parent / "fixtures"
OPS_ROOT = FIXTURES / "ops"
ANSIBLE_ROOT = OPS_ROOT / "ansible"
GROUP_VARS = ANSIBLE_ROOT / "inventory/front/group_vars/front.yaml"
FRONT_DIR = OPS_ROOT / "fronts/umrs-front"
FRONT_COMPOSE = FRONT_DIR / "docker-compose.yaml"
FRONT_START = FRONT_DIR / "start.sh"
FRONT_STOP = FRONT_DIR / "stop.sh"
FRONT_SETUP = FRONT_DIR / "setup.sh"
FRONTS = ("alpha", "beta")
PRIMARY, SECONDARY = FRONTS
