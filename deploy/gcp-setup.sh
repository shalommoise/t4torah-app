#!/usr/bin/env bash
# Creates the Google Cloud side of the Time4Torah server. Run on YOUR LAPTOP,
# with the gcloud CLI installed and logged in (`gcloud auth login`).
#
# What it creates (all inside the free tier when left as below):
#   - a service account for the VM that can ONLY add files to the backup bucket
#   - a private backup bucket in a free-tier US region, files deleted after 30 days
#   - a firewall rule allowing SSH only from Google's IAP range (no public SSH)
#   - one e2-micro VM, Debian 13, 30 GB standard disk, no public ports open
#
# Usage:
#   PROJECT=my-gcp-project ./deploy/gcp-setup.sh
# Optional overrides: REGION, ZONE, VM, SA_NAME, BACKUP_BUCKET, NETWORK,
# DELETE_DEFAULT_SSH=yes (removes the project-wide 0.0.0.0/0 SSH/RDP rules).
set -euo pipefail

PROJECT="${PROJECT:?Set PROJECT to your Google Cloud project ID}"
REGION="${REGION:-us-central1}"       # free tier: us-west1, us-central1, us-east1
ZONE="${ZONE:-us-central1-a}"
VM="${VM:-t4torah-vm}"
SA_NAME="${SA_NAME:-t4torah-vm}"
BACKUP_BUCKET="${BACKUP_BUCKET:-${PROJECT}-t4torah-backups}"
NETWORK="${NETWORK:-default}"
DELETE_DEFAULT_SSH="${DELETE_DEFAULT_SSH:-no}"
SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
IAP_RANGE="35.235.240.0/20"

case "$REGION" in
  us-west1|us-central1|us-east1) ;;
  *) echo "REGION $REGION is not an e2-micro free-tier region" >&2; exit 1 ;;
esac

echo "==> Project $PROJECT, zone $ZONE"
gcloud config set project "$PROJECT" >/dev/null
gcloud services enable compute.googleapis.com iap.googleapis.com storage.googleapis.com

echo "==> Service account $SA"
if ! gcloud iam service-accounts describe "$SA" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$SA_NAME" --display-name="Time4Torah VM"
fi

echo "==> Backup bucket gs://$BACKUP_BUCKET"
if ! gcloud storage buckets describe "gs://$BACKUP_BUCKET" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BACKUP_BUCKET" \
    --location="$REGION" \
    --default-storage-class=STANDARD \
    --uniform-bucket-level-access \
    --public-access-prevention
fi
LIFECYCLE_FILE="$(mktemp)"
trap 'rm -f "$LIFECYCLE_FILE"' EXIT
cat > "$LIFECYCLE_FILE" <<'JSON'
{ "rule": [ { "action": { "type": "Delete" }, "condition": { "age": 30 } } ] }
JSON
gcloud storage buckets update "gs://$BACKUP_BUCKET" --lifecycle-file="$LIFECYCLE_FILE"
# objectCreator = can add new files, cannot read, overwrite or delete them.
# A compromised VM therefore cannot wipe the backups.
gcloud storage buckets add-iam-policy-binding "gs://$BACKUP_BUCKET" \
  --member="serviceAccount:$SA" --role="roles/storage.objectCreator" >/dev/null

echo "==> Firewall: SSH only through IAP"
if ! gcloud compute firewall-rules describe t4torah-allow-iap-ssh >/dev/null 2>&1; then
  gcloud compute firewall-rules create t4torah-allow-iap-ssh \
    --network="$NETWORK" --direction=INGRESS --action=allow \
    --rules=tcp:22 --source-ranges="$IAP_RANGE" --target-tags=t4torah
fi
if [ "$DELETE_DEFAULT_SSH" = "yes" ]; then
  # These open SSH/RDP to the whole internet for EVERY VM in the network.
  # Only delete them if no other VM in this project relies on them.
  for rule in default-allow-ssh default-allow-rdp; do
    if gcloud compute firewall-rules describe "$rule" >/dev/null 2>&1; then
      gcloud compute firewall-rules delete "$rule" --quiet
    fi
  done
else
  echo "    (kept default-allow-ssh/rdp; rerun with DELETE_DEFAULT_SSH=yes to remove them)"
fi

echo "==> VM $VM"
if ! gcloud compute instances describe "$VM" --zone="$ZONE" >/dev/null 2>&1; then
  gcloud compute instances create "$VM" \
    --zone="$ZONE" \
    --machine-type=e2-micro \
    --image-family=debian-13 --image-project=debian-cloud \
    --boot-disk-size=30GB --boot-disk-type=pd-standard \
    --service-account="$SA" --scopes=cloud-platform \
    --tags=t4torah \
    --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
    --metadata=enable-oslogin=TRUE
fi

cat <<EOF

Done. Next:
  gcloud compute ssh $VM --zone=$ZONE --tunnel-through-iap
then follow docs/DEPLOY.md step 3. Backup bucket: $BACKUP_BUCKET
EOF
