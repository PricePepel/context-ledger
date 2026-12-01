"""python -m latent_hub pull ...: the only command so far (see pull.py)."""
import sys

from .pull import main

if len(sys.argv) < 2 or sys.argv[1] != "pull":
    print("Usage: python -m latent_hub pull --model ORG/NAME [--model ...] --from HTTPS_URL [--folder DIR] [--yes]")
    sys.exit(2)
sys.exit(main())
